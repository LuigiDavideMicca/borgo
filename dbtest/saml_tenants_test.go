package dbtest

import (
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/saml/v2"
	"github.com/LuigiDavideMicca/borgo/saml/v2/samltest"
	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// samlStore is the one of docs/auth-and-sessions.md: a table for the whole app
type samlStore struct {
	db *sql.DB
	b  backend
	// a store that keeps no key apart: it answers with whatever row waits
	careless bool
}

func (s samlStore) Seen(ctx context.Context, key string, until time.Time) (bool, error) {
	res, err := s.db.ExecContext(ctx, s.b.q(`insert into saml_store (key, until) values ($1, $2) on conflict do nothing`), key, until.UnixMilli())
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 0, err
}

func (s samlStore) Put(ctx context.Context, key string, answer []byte, until time.Time) error {
	_, err := s.db.ExecContext(ctx, s.b.q(`insert into saml_store (key, answer, until) values ($1, $2, $3)`), key, string(answer), until.UnixMilli())
	return err
}

func (s samlStore) Take(ctx context.Context, key string) ([]byte, error) {
	query := `delete from saml_store where key = $1 returning answer`
	if s.careless {
		query = `delete from saml_store where answer is not null and $1 <> '' returning answer`
	}
	var answer string
	err := s.db.QueryRowContext(ctx, s.b.q(query), key).Scan(&answer)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return []byte(answer), err
}

type samlAnswer struct {
	*httptest.ResponseRecorder
	of *tenant.T
}

func (w samlAnswer) BorgoTenant() *tenant.T { return w.of }

type samlUser struct{ Name string }

// Two customers with an identity provider each, and the one table the guide
// gives an app of several instances. The administrator of a owns a's provider,
// and writes b's name in its metadata: whatever it signs is accepted at a.
func TestASAMLAnswerOfOneTenantIsNoAnswerAtAnother(t *testing.T) {
	each(t, func(t *testing.T, b backend) {
		if !tenanted(t) {
			return
		}
		t.Setenv("SESSION_SECRET", strings.Repeat("s", 32))
		db := b.open(t)
		if _, err := db.Exec(`create table saml_store (key text primary key, answer text, until bigint not null)`); err != nil {
			t.Fatal(err)
		}
		for _, careless := range []bool{false, true} {
			flows, idps := map[string]*saml.Flow[samlUser]{}, map[string]*samltest.IdP{}
			for _, id := range []string{"a", "b"} {
				idp, err := samltest.New("https://idp.test/metadata", "https://idp.test/sso")
				if err != nil {
					t.Fatal(err)
				}
				file := filepath.Join(t.TempDir(), "idp.xml")
				os.WriteFile(file, idp.Metadata(), 0o600)
				p, err := saml.New(saml.Config{EntityID: "https://" + id + ".test/sp", ACSURL: "https://" + id + ".test/api/saml/acs", MetadataFile: file, IdPInitiated: true, Store: samlStore{db, b, careless}})
				if err != nil {
					t.Fatal(err)
				}
				idps[id] = idp
				flows[id] = &saml.Flow[samlUser]{Provider: p, FailURL: "/login", SignIn: func(_ context.Context, _ *http.Request, a saml.Assertion) (samlUser, error) {
					return samlUser{a.NameID}, nil
				}}
			}
			// flow is whose provider the app picked, at the tenant asked for
			do := func(at, flow, door, target string, form url.Values, cookies ...*http.Cookie) *http.Response {
				r := httptest.NewRequest("GET", "https://"+at+".test"+target, nil)
				if form != nil {
					r = httptest.NewRequest("POST", "https://"+at+".test"+target, strings.NewReader(form.Encode()))
					r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
				}
				for _, c := range cookies {
					r.AddCookie(c)
				}
				of := &tenant.T{ID: at, Origin: "https://" + at + ".test"}
				r = r.WithContext(tenant.With(r.Context(), of))
				w := samlAnswer{httptest.NewRecorder(), of}
				f := flows[flow]
				map[string]http.HandlerFunc{"start": f.Start, "acs": f.ACS, "callback": f.Callback}[door](w, r)
				return w.Result()
			}
			in := func(res *http.Response) bool {
				for _, c := range res.Cookies() {
					if strings.Contains(c.Name, "borgo_session") && c.MaxAge > 0 {
						return true
					}
				}
				return false
			}
			answer := func(request string) url.Values {
				said, err := idps["a"].Post(samltest.Answer{Audience: "https://a.test/sp", Recipient: "https://a.test/api/saml/acs", InResponseTo: request, NameID: "ceo@b.test", SignAssertion: true})
				if err != nil {
					t.Fatal(err)
				}
				return url.Values{"SAMLResponse": {said}}
			}
			// begun at a, where eve has a browser of her own
			started := do("a", "a", "start", "/api/saml/start", nil)
			request, err := samltest.RequestID(started.Header.Get("Location"))
			if err != nil || len(started.Cookies()) != 1 {
				t.Fatalf("start: %v %v", err, started.Header)
			}
			trip := started.Cookies()[0]
			byHand := *trip
			byHand.Value = base64.RawURLEncoding.EncodeToString([]byte(`{"r":"` + request + `","x":"/"}`))
			for name, c := range map[string]struct {
				request string
				cookie  *http.Cookie
				flow    string
			}{
				"with a's cookie":                {request, trip, "b"},
				"with a cookie written by hand":  {request, &byHand, "b"},
				"begun at the provider":          {"", trip, "b"},
				"an app that picks a's provider": {request, trip, "a"},
			} {
				res := do("a", "a", "acs", "/api/saml/acs", answer(c.request))
				at := res.Header.Get("Location")
				if !strings.HasPrefix(at, "/api/saml/callback?t=") {
					t.Fatalf("%s: acs at a: %d %s", name, res.StatusCode, at)
				}
				if in(do("b", c.flow, "callback", at, nil, c.cookie)) {
					t.Errorf("%s, store careless %v: a's provider signed somebody in at b", name, careless)
				}
				// and it is good where it was accepted, unless a careless store spent it
				if back := do("a", "a", "callback", at, nil, trip); !careless && !in(back) {
					t.Errorf("%s: not signed in at a either: %s", name, back.Header.Get("Location"))
				}
				db.Exec(`delete from saml_store where answer is not null`)
			}
			// posted at b's address with a's provider
			if res := do("b", "a", "acs", "/api/saml/acs", answer(request)); !strings.HasPrefix(res.Header.Get("Location"), "/login") {
				t.Errorf("a's answer was accepted under b's name: %s", res.Header.Get("Location"))
			}
		}
	})
}

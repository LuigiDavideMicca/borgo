// Package borgotest is for the tests of an app built on borgo: a request
// made the way a page makes one, as whoever is signed in, sent through the
// same chain borgo.Serve puts around a handler, and an answer read without
// ceremony.
//
//	func TestOnlyTheOwnerDeletes(t *testing.T) {
//		r := borgotest.As(borgotest.Request(t, "DELETE /api/tasks/7", nil), Me{UserID: 2})
//		borgotest.Do(t, http.HandlerFunc(DeleteTask), r).Status(t, http.StatusForbidden)
//	}
//
// Nothing here listens on a port, and nothing here is needed to run an app.
package borgotest

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2"
	"github.com/LuigiDavideMicca/borgo/v2/internal/tagwatch"
	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// Request is a request as the generated client sends it: target is
// "METHOD /path", the way a route is written; a body that is not nil is
// sent as JSON, with the Content-Type borgo.Bind asks for. A pattern's
// {name} is not filled in: write the path the request is for. Path values
// are set when the request goes through a mux; for a handler called
// directly, SetPath sets them.
func Request(t testing.TB, target string, body any) *http.Request {
	t.Helper()
	method, path, ok := strings.Cut(target, " ")
	if !ok || !strings.HasPrefix(path, "/") {
		t.Fatalf("borgotest.Request: %q is not \"METHOD /path\"", target)
	}
	var payload bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&payload).Encode(body); err != nil {
			t.Fatalf("borgotest.Request: the body does not encode as json: %v", err)
		}
	}
	r := httptest.NewRequest(method, path, &payload)
	if body != nil {
		r.Header.Set("Content-Type", "application/json")
	}
	return r
}

// As is the request made by whoever session describes: borgo.GetSession in
// the handler reads it. No cookie, no secret, no CheckSession - the test
// says who is calling, as an app's own middleware would.
func As(r *http.Request, session any) *http.Request { return borgo.WithSession(r, session) }

// SetPath gives a request the values a route's pattern would have taken
// from its path, for a handler a test calls without a mux:
//
//	borgotest.SetPath(r, "id", "7")
func SetPath(r *http.Request, pairs ...string) *http.Request {
	for i := 0; i+1 < len(pairs); i += 2 {
		r.SetPathValue(pairs[i], pairs[i+1])
	}
	return r
}

// Answer is what a handler wrote.
type Answer struct {
	*httptest.ResponseRecorder
	tags *tagwatch.Watch
}

// Do runs a handler on a request inside borgo's own chain - the panic
// recovery, the compression, the guard on cookies and caching that Serve
// puts around every route - and returns what it wrote. A handler that
// panics answers 500 here, as it does in production.
func Do(t testing.TB, h http.Handler, r *http.Request) *Answer {
	t.Helper()
	w := httptest.NewRecorder()
	ctx, tags := tagwatch.With(r.Context())
	var to http.ResponseWriter = w
	if of := tenant.From(ctx); of != nil {
		to = &tenantWriter{w, of}
	}
	borgo.Middleware(h).ServeHTTP(to, r.WithContext(ctx))
	return &Answer{ResponseRecorder: w, tags: tags}
}

// Invalidated fails the test unless the handler invalidated exactly these
// tags with borgo.InvalidateTags, in any order and each named once; with no
// tag, unless it invalidated none:
//
//	borgotest.Do(t, h, r).Status(t, http.StatusCreated).Invalidated(t, "tasks")
//
// A tag dropped with borgo.RevalidateTag is not counted: that call is not
// told whose request it is for.
func (a *Answer) Invalidated(t testing.TB, want ...string) *Answer {
	t.Helper()
	once := func(tags []string) []string {
		for i, tag := range tags {
			tags[i] = strings.TrimSpace(tag)
		}
		slices.Sort(tags)
		return slices.Compact(tags)
	}
	got, wanted := once(a.tags.Tags()), once(slices.Clone(want))
	if !slices.Equal(got, wanted) {
		t.Fatalf("invalidated tags %q, want %q", got, wanted)
	}
	return a
}

// Status fails the test when the status is another, and shows the body:
// the body is usually where the reason is.
func (a *Answer) Status(t testing.TB, want int) *Answer {
	t.Helper()
	if a.Code != want {
		t.Fatalf("status %d, want %d: %s", a.Code, want, strings.TrimSpace(a.Body.String()))
	}
	return a
}

// JSON decodes the body into a value, and fails the test when it is not
// json for it.
func (a *Answer) JSON(t testing.TB, into any) *Answer {
	t.Helper()
	if err := json.Unmarshal(a.Body.Bytes(), into); err != nil {
		t.Fatalf("the body is not json for %T: %v\n%s", into, err, a.Body.String())
	}
	return a
}

// Cookie is the cookie of that name the handler set, or nil.
func (a *Answer) Cookie(name string) *http.Cookie {
	for _, c := range a.Result().Cookies() {
		if c.Name == name {
			return c
		}
	}
	return nil
}

// Allowed asserts that the app's decision lets whoever session describes do
// action, to the resource of that id for an action on one thing. A nil
// session is a visitor who is not signed in. It asks what every door of the
// app asks - a route's permit=, a page's guard, can() in a loader - so one
// table of these is the test of who may do what:
//
//	func TestWhoMayDelete(t *testing.T) {
//		borgotest.Allowed(t, Me{UserID: 1, Admin: true}, DeleteTask, "7")
//		borgotest.Denied(t, Me{UserID: 2}, DeleteTask, "7")
//		borgotest.Denied(t, nil, DeleteTask, "7")
//	}
//
// The decision is the one borgogen mounted: the test is in the api package,
// or imports it. An app that also decides about many at once
// (//borgo:permit-each) is asked both ways, and the two have to agree.
func Allowed(t testing.TB, session any, action borgo.Action, resource ...string) {
	t.Helper()
	allowed, err := decide(session, action, resource)
	if err != nil {
		t.Errorf("%s could not be decided for %s: %v", asked(action, resource), whoIs(session), err)
	} else if !allowed {
		t.Errorf("%s may not %s, and should", whoIs(session), asked(action, resource))
	}
}

// Denied asserts the opposite, and that it was decided: a decision that
// failed with an error denies too, and fails the test, or a database that is
// down would pass every one of these.
func Denied(t testing.TB, session any, action borgo.Action, resource ...string) {
	t.Helper()
	allowed, err := decide(session, action, resource)
	if err != nil {
		t.Errorf("%s was denied to %s by an error, not by a decision: %v", asked(action, resource), whoIs(session), err)
	} else if allowed {
		t.Errorf("%s may %s, and should not", whoIs(session), asked(action, resource))
	}
}

func decide(session any, action borgo.Action, resource []string) (bool, error) {
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	if session != nil {
		r = As(r, session)
	}
	allowed, err := borgo.Decide(r, action, resource...)
	if err != nil || len(resource) != 1 {
		return allowed, err
	}
	for _, one := range borgo.CanEach(r, action, []string{resource[0], resource[0]}) {
		if one != allowed {
			return false, fmt.Errorf("the decision about one says %v, and the one about many (//borgo:permit-each) says %v", allowed, one)
		}
	}
	return allowed, nil
}

func whoIs(session any) string {
	if session == nil {
		return "a visitor who is not signed in"
	}
	return fmt.Sprintf("%+v", session)
}

func asked(action borgo.Action, resource []string) string {
	return strings.Join(append([]string{action.Name()}, resource...), " ")
}

// InTenant is r as a request of the tenant with this ID, for a handler of an
// app with //borgo:tenant. The tenant is looked up as borgo.InTenant does; in
// an app with no function under //borgo:tenant-by-id it has its ID alone.
func InTenant(t testing.TB, r *http.Request, id string) *http.Request {
	t.Helper()
	if tenant.On() && tenant.Finder() == nil && borgo.ValidTenantID(id) {
		return r.WithContext(tenant.With(r.Context(), &tenant.T{ID: id}))
	}
	ctx, err := borgo.InTenant(r.Context(), id)
	if err != nil {
		t.Fatalf("borgotest.InTenant: %v", err)
	}
	return r.WithContext(ctx)
}

// tenantWriter says whose the answer is, as the front's writer does:
// borgo.SetSession asks it
type tenantWriter struct {
	*httptest.ResponseRecorder
	of *tenant.T
}

func (w *tenantWriter) BorgoTenant() *tenant.T { return w.of }

// Tenants sends the same request as each tenant, and fails when an answer
// holds what is another's: a query without its tenant_id, a cache of the
// app's own with one tenant's rows under a key that names none. marks is, for
// each tenant, words that are in its data and in nobody else's - seed them:
//
//	borgotest.Tenants(t, handler, func() *http.Request {
//		return borgotest.Request(t, "GET /api/invoices", nil)
//	}, map[string][]string{"acme": {"ACME-SECRET"}, "globex": {"GLOBEX-SECRET"}})
//
// The tenants are asked in turn, twice over, so the second time finds whatever
// the first left behind. The others' words are looked for whatever the status.
// An answer that is not a 2xx, or that holds none of its own tenant's words,
// fails as well: a 401 for everybody would prove nothing. A tenant whose marks
// are empty may answer anything but the others' words. In JSON <, > and & are
// written \u003c, \u003e and \u0026: choose marks without them.
func Tenants(t testing.TB, h http.Handler, request func() *http.Request, marks map[string][]string) {
	t.Helper()
	ids := make([]string, 0, len(marks))
	for id := range marks {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	if len(ids) < 2 {
		t.Fatal("borgotest.Tenants: two tenants at least: one alone reads nobody else's data")
	}
	for range 2 {
		for _, id := range ids {
			a := Do(t, h, InTenant(t, request(), id))
			said := a.Body.String()
			for name, values := range a.Header() {
				said += "\n" + name + ": " + strings.Join(values, ", ")
			}
			for _, other := range ids {
				for _, mark := range marks[other] {
					if other != id && strings.Contains(said, mark) {
						t.Errorf("borgotest.Tenants: the answer to %s (%d) holds %q, which is %s's", id, a.Code, mark, other)
					}
				}
			}
			own := len(marks[id]) == 0
			if !own && (a.Code < 200 || a.Code > 299) {
				t.Errorf("borgotest.Tenants: %s was answered %d: nothing was shown, of anybody's", id, a.Code)
				own = true
			}
			for _, mark := range marks[id] {
				own = own || strings.Contains(said, mark)
			}
			if !own {
				t.Errorf("borgotest.Tenants: the answer to %s (%d) holds none of its own words %q: nothing was shown of the others'", id, a.Code, marks[id])
			}
		}
	}
}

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
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo"
	"github.com/LuigiDavideMicca/borgo/internal/tagwatch"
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
	borgo.Middleware(h).ServeHTTP(w, r.WithContext(ctx))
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

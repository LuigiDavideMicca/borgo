package borgo

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const pathSecret = "tok3nS3cret"

func TestLoggedPathNamesEveryParameterByItsRoute(t *testing.T) {
	pages := compileRoutes("1", []policyEntry{{pattern: "/"}, {pattern: "/invite/:token"}, {pattern: "/w/:slug/people"}, {pattern: "/docs"}})
	names := newPathNames([]string{
		"GET /api/invite/{token}",
		"POST /api/invite/{token}/accept",
		"GET /api/tasks/{id}",
		"GET /api/tasks/new",
		"GET /api/files/{path...}",
		"GET /api/static/",
		"GET /api/exact/{$}",
	}, func() *routeTable { return pages })
	for _, tc := range []struct {
		path  string
		label routeLabel
		want  string
	}{
		{"/invite/" + pathSecret, routeLabel{pattern: "/invite/:token"}, "/invite/[token]"},
		{"/api/invite/" + pathSecret, routeLabel{pattern: "GET /api/invite/{token}"}, "/api/invite/[token]"},
		{"/api/files/a/" + pathSecret, routeLabel{pattern: "GET /api/files/{path...}"}, "/api/files/[...path]"},
		{"/assets/app-1a2b.js", routeLabel{file: true}, "/assets/app-1a2b.js"},
		// what nothing labelled is named from the table
		{"/invite/" + pathSecret + "/", routeLabel{}, "/invite/[token]"},
		{"//invite//" + pathSecret, routeLabel{}, "/invite/[token]"},
		{"/x/../invite/" + pathSecret, routeLabel{}, "/invite/[token]"},
		{"/w/" + pathSecret + "/people", routeLabel{}, "/w/[slug]/people"},
		{"/api/invite/" + pathSecret, routeLabel{pattern: "/api/*"}, "/api/invite/[token]"},
		{"/api/invite/" + pathSecret + "/accept", routeLabel{}, "/api/invite/[token]/accept"},
		{"/api/tasks/new", routeLabel{}, "/api/tasks/new"},
		{"/api/tasks/" + pathSecret, routeLabel{}, "/api/tasks/[id]"},
		{"/api/static/" + pathSecret, routeLabel{}, "/api/static/[...]"},
		// and what no route names keeps its first segment
		{"/api/invite/" + pathSecret + "/x", routeLabel{}, "/api/[...]"},
		{"/api/exact/" + pathSecret, routeLabel{}, "/api/[...]"},
		{"/nothing/" + pathSecret, routeLabel{}, "/nothing/[...]"},
		{"/wp-login.php", routeLabel{}, "/wp-login.php"},
		{"/", routeLabel{}, "/"},
	} {
		label := tc.label
		if got := loggedPath(tc.path, &label, names); got != tc.want {
			t.Errorf("%q labelled %+v: logged as %q, want %q", tc.path, tc.label, got, tc.want)
		}
	}

	// a page table not read yet cannot say which segment is a token: the
	// whole path goes, but an /api path is still named by the api
	unread := newPathNames([]string{"GET /api/invite/{token}"}, func() *routeTable { return nil })
	for p, want := range map[string]string{
		"/" + pathSecret:                   "/[...]",
		"/invite/" + pathSecret:            "/[...]",
		"/api/invite/" + pathSecret:        "/api/invite/[token]",
		"/api/invite/" + pathSecret + "/x": "/api/[...]",
	} {
		if got := loggedPath(p, &routeLabel{}, unread); got != want {
			t.Errorf("%q with the page table unread: %q, want %q", p, got, want)
		}
	}
	// an api served alone has no pages, and its own routes name everything
	alone := newPathNames([]string{"GET /{token}"}, nil)
	if got := loggedPath("/"+pathSecret, &routeLabel{}, alone); got != "/[token]" {
		t.Errorf("a root wildcard of an api served alone: %q", got)
	}
	if got := loggedPath("/", &routeLabel{}, alone); got != "/" {
		t.Errorf("a wildcard takes no empty segment: %q", got)
	}
	if got := loggedPath("/orders/7", &routeLabel{}, nil); got != "/orders/[...]" {
		t.Errorf("with no routes at all: %q", got)
	}
}

// The property, end to end through the public port: whatever answers a
// request for an address with a token in it - the page, the api, a 405, a
// redirect to the canonical spelling, a refusal of the app's middleware, a
// 404 - the access log never holds the token.
func TestATokenInAPathNeverReachesTheAccessLog(t *testing.T) {
	buf := captured(t)
	var tableReads int32
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			atomic.AddInt32(&tableReads, 1)
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": []map[string]any{
				{"pattern": "/invite/:token"}, {"pattern": "/verify/:token"}, {"pattern": "/reset/:token"},
			}})
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if strings.HasPrefix(r.URL.Path, "/nothing") {
			w.WriteHeader(http.StatusNotFound)
		}
		io.WriteString(w, "<html>page</html>")
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)

	mux := http.NewServeMux()
	patterns := []string{"GET /api/invite/{token}", "POST /api/invite/{token}/accept", "GET /api/files/{path...}"}
	for _, p := range patterns {
		mux.HandleFunc(p, func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "ok") })
	}
	type key struct{}
	// what an app's auth middleware does: a copy of the request with a value
	// in its context, or a refusal before the mux has matched anything
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/accept") && r.Header.Get("Authorization") == "" {
			http.Error(w, "sign in", http.StatusUnauthorized)
			return
		}
		mux.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), key{}, 1)))
	})
	front := newFrontHandler(api, frontOptions{access: true, apiPatterns: patterns, trusted: trustAll}, u, testInternalKey, time.Second)

	requests := []struct {
		method, target, want string
		status               int
	}{
		{"GET", "/invite/" + pathSecret, "/invite/[token]", 200},
		{"GET", "/invite/" + pathSecret + "?again=" + pathSecret, "/invite/[token]", 200},
		{"HEAD", "/verify/" + pathSecret, "/verify/[token]", 200},
		{"GET", "/reset/" + pathSecret + "/", "/reset/[token]", http.StatusPermanentRedirect},
		{"GET", "/invite/a%2F" + pathSecret, "/invite/[...]", http.StatusBadRequest},
		{"GET", "/nothing/" + pathSecret, "/nothing/[...]", http.StatusNotFound},
		{"GET", "/api/invite/" + pathSecret, "/api/invite/[token]", 200},
		{"DELETE", "/api/invite/" + pathSecret, "/api/invite/[token]", http.StatusMethodNotAllowed},
		{"POST", "/api/invite/" + pathSecret + "/accept", "/api/invite/[token]/accept", http.StatusUnauthorized},
		{"GET", "/api/invite/" + pathSecret + "/more", "/api/[...]", http.StatusNotFound},
		{"GET", "/api/files/dir/" + pathSecret, "/api/files/[...path]", 200},
	}
	for _, rq := range requests {
		w := httptest.NewRecorder()
		front.ServeHTTP(w, httptest.NewRequest(rq.method, rq.target, nil))
		if w.Code != rq.status {
			t.Errorf("%s %s answered %d, want %d", rq.method, rq.target, w.Code, rq.status)
		}
	}
	if atomic.LoadInt32(&tableReads) == 0 {
		t.Fatal("the page table was never read: the pages were not named by it")
	}
	recs := records(t, buf)
	var logged []map[string]any
	for _, rec := range recs {
		if rec["msg"] == "request" {
			logged = append(logged, rec)
		}
	}
	if len(logged) != len(requests) {
		t.Fatalf("want one record per request, %d, got %d: %s", len(requests), len(logged), buf.String())
	}
	for i, rq := range requests {
		if logged[i]["path"] != rq.want {
			t.Errorf("%s %s logged as %v, want %q", rq.method, rq.target, logged[i]["path"], rq.want)
		}
	}
	if strings.Contains(buf.String(), pathSecret) {
		t.Errorf("the token reached the access log:\n%s", buf.String())
	}
}

// Before the render service has handed over its page table, the front cannot
// tell a page's token from its name: it writes no segment of the path.
func TestAPathIsNotLoggedWhileThePageTableIsUnread(t *testing.T) {
	buf := captured(t)
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			http.Error(w, "starting", http.StatusServiceUnavailable)
			return
		}
		io.WriteString(w, "<html>page</html>")
	}))
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := newFrontHandler(http.NotFoundHandler(), frontOptions{access: true, trusted: trustAll}, u, testInternalKey, time.Second)
	w := httptest.NewRecorder()
	front.ServeHTTP(w, httptest.NewRequest("GET", "/invite/"+pathSecret, nil))
	if w.Code != 200 {
		t.Fatalf("the page answered %d", w.Code)
	}
	recs := records(t, buf)
	var paths []any
	for _, rec := range recs {
		if rec["msg"] == "request" {
			paths = append(paths, rec["path"])
		}
	}
	if len(paths) != 1 || paths[0] != "/[...]" {
		t.Errorf("logged paths %v, want [/[...]]", paths)
	}
	if strings.Contains(buf.String(), pathSecret) {
		t.Errorf("the token reached the log:\n%s", buf.String())
	}
}

// An api served alone writes its log through the same names.
func TestAnAPIServedAloneNamesItsPathsToo(t *testing.T) {
	buf := captured(t)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/verify/{token}", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "ok") })
	h := observeRequests(nil, false, observation{accessLog: true, names: newPathNames([]string{"GET /api/verify/{token}"}, nil)},
		apiOnlyHandler(&securityConfig{}, 0, nil, mux, nil))
	for _, m := range []string{"GET", "PUT"} {
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(m, "/api/verify/"+pathSecret, nil))
	}
	n := 0
	for _, rec := range records(t, buf) {
		if rec["msg"] == "request" {
			n++
			if rec["path"] != "/api/verify/[token]" {
				t.Errorf("logged as %v", rec["path"])
			}
		}
	}
	if n != 2 {
		t.Fatalf("want two records, got %d: %s", n, buf.String())
	}
	if strings.Contains(buf.String(), pathSecret) {
		t.Errorf("the token reached the log:\n%s", buf.String())
	}
}

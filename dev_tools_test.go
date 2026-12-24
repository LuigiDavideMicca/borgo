package borgo

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestDevToolCaller(t *testing.T) {
	cases := []struct {
		name              string
		remote, host      string
		origin, fetchSite string
		want              bool
	}{
		{"curl on this machine", "127.0.0.1:50000", "localhost:3000", "", "", true},
		{"ipv6 loopback", "[::1]:50000", "[::1]:3000", "", "", true},
		{"the app's own page", "127.0.0.1:50000", "localhost:3000", "http://localhost:3000", "same-origin", true},
		{"a name under localhost", "127.0.0.1:50000", "app.localhost:3000", "http://app.localhost:3000", "", true},
		{"a phone on the network", "192.168.1.20:50000", "192.168.1.10:3000", "", "", false},
		{"a phone asking by a loopback name", "192.168.1.20:50000", "localhost:3000", "", "", false},
		{"a public name pointed here (rebinding)", "127.0.0.1:50000", "evil.example:3000", "", "", false},
		{"a page of another site", "127.0.0.1:50000", "localhost:3000", "https://evil.example", "", false},
		{"another local port's page", "127.0.0.1:50000", "localhost:3000", "http://localhost:8080", "", false},
		{"cross-site by the browser's own word", "127.0.0.1:50000", "localhost:3000", "", "cross-site", false},
		{"same-site is not same-origin", "127.0.0.1:50000", "localhost:3000", "", "same-site", false},
		{"an origin that is not one", "127.0.0.1:50000", "localhost:3000", "null", "", false},
	}
	for _, c := range cases {
		r := httptest.NewRequest("POST", "http://"+c.host+"/__borgo/dev/open", nil)
		r.RemoteAddr = c.remote
		r.Host = c.host
		if c.origin != "" {
			r.Header.Set("Origin", c.origin)
		}
		if c.fetchSite != "" {
			r.Header.Set("Sec-Fetch-Site", c.fetchSite)
		}
		if got := devToolCaller(r); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

func TestDevToolPaths(t *testing.T) {
	for _, p := range []string{"/__borgo/dev/errors.json", "/__borgo/dev/error", "/__borgo/dev/open"} {
		if !devToolPath(p) {
			t.Errorf("%s is one", p)
		}
	}
	for _, p := range []string{"/__borgo/dev", "/__borgo/dev/css", "/__borgo/dev/js", "/__borgo/routes", "/__borgo/dev/open/x"} {
		if devToolPath(p) {
			t.Errorf("%s is not one", p)
		}
	}
}

// the overlay's addresses reach the render service in dev, for a caller on
// this machine; in production they are what every /__borgo/ name is
func TestFrontPassesTheDevToolsInDevOnly(t *testing.T) {
	var seen http.Header
	renderer := fakeRenderer(t, &seen)
	defer renderer.Close()
	dev := httptest.NewServer(frontWith(t, renderer, frontOptions{trusted: trustAll, dev: true, devCh: newDevChannel()}))
	defer dev.Close()
	prod := httptest.NewServer(frontWith(t, renderer, frontOptions{trusted: trustAll}))
	defer prod.Close()
	ask := func(base, method, path string, headers map[string]string) int {
		t.Helper()
		req, _ := http.NewRequest(method, base+path, nil)
		for k, v := range headers {
			if k == "Host" {
				req.Host = v
			} else {
				req.Header.Set(k, v)
			}
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	for _, p := range []struct{ method, path string }{{"GET", "/__borgo/dev/errors.json"}, {"POST", "/__borgo/dev/error"}, {"POST", "/__borgo/dev/open"}} {
		seen = nil
		if code := ask(dev.URL, p.method, p.path, nil); code == 404 || code == 403 || seen == nil {
			t.Errorf("%s %s in dev: %d forwarded=%v", p.method, p.path, code, seen != nil)
		}
		seen = nil
		if code := ask(prod.URL, p.method, p.path, nil); code != 404 || seen != nil {
			t.Errorf("%s %s in production: %d forwarded=%v", p.method, p.path, code, seen != nil)
		}
		seen = nil
		if code := ask(dev.URL, p.method, p.path, map[string]string{"Host": "evil.example"}); code != 403 || seen != nil {
			t.Errorf("%s %s asked by a name that is not loopback: %d forwarded=%v", p.method, p.path, code, seen != nil)
		}
		seen = nil
		if code := ask(dev.URL, p.method, p.path, map[string]string{"Origin": "https://evil.example"}); code != 403 || seen != nil {
			t.Errorf("%s %s from another origin: %d forwarded=%v", p.method, p.path, code, seen != nil)
		}
	}
	// the address as written, not as cleaned: a dot segment is not a way in
	seen = nil
	if code := ask(dev.URL, "GET", "/x/../__borgo/dev/errors.json", nil); code != 404 || seen != nil {
		t.Errorf("a dot segment: %d forwarded=%v", code, seen != nil)
	}
}

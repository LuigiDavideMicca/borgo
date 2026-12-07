package borgo

import (
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"strings"
	"testing"
)

func TestNoindexIsABoolean(t *testing.T) {
	for v, want := range map[string]bool{"": false, "0": false, "false": false, "1": true, "true": true, "T": true} {
		t.Setenv("BORGO_NOINDEX", v)
		cfg, err := securityFromEnv()
		if err != nil || cfg.noindex != want {
			t.Errorf("BORGO_NOINDEX=%q: noindex %v, %v", v, cfg != nil && cfg.noindex, err)
		}
	}
	for _, bad := range []string{"yes", "staging", "1\r", " 1"} {
		t.Setenv("BORGO_NOINDEX", bad)
		if _, err := securityFromEnv(); err == nil || !strings.Contains(err.Error(), "BORGO_NOINDEX") {
			t.Errorf("BORGO_NOINDEX=%q: %v", bad, err)
		}
		if err := CheckEnv(); err == nil || !strings.Contains(err.Error(), "BORGO_NOINDEX") {
			t.Errorf("CheckEnv let BORGO_NOINDEX=%q through", bad)
		}
	}
}

func TestNoindexOnEveryResponse(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Link", "</a.css>; rel=preload")
		w.WriteHeader(http.StatusEarlyHints)
		w.Header().Set("Content-Type", "text/html")
		w.Write([]byte("<html>"))
	}))
	defer upstream.Close()
	target, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	proxy := httputil.NewSingleHostReverseProxy(target)
	app := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/json":
			JSON(w, http.StatusOK, map[string]string{"ok": "yes"})
		case "/listed":
			// a page that asks to be listed does not overrule the deployment
			w.Header().Set("X-Robots-Tag", "all")
			w.Write([]byte("listed"))
		case "/flush":
			w.(http.Flusher).Flush()
		case "/proxied":
			proxy.ServeHTTP(w, r)
		case "/robots.txt":
			w.Write([]byte("User-agent: *\nAllow: /\nSitemap: https://example.com/sitemap.xml\n"))
		default:
			http.NotFound(w, r)
		}
	})
	for _, headers := range []string{"", "0"} {
		t.Setenv("BORGO_SECURITY_HEADERS", headers)
		t.Setenv("BORGO_NOINDEX", "1")
		cfg, err := securityFromEnv()
		if err != nil {
			t.Fatal(err)
		}
		front := httptest.NewServer(cfg.middleware(app))
		for _, path := range []string{"/json", "/listed", "/flush", "/proxied", "/missing", "/robots.txt"} {
			res, err := http.Get(front.URL + path)
			if err != nil {
				t.Fatal(err)
			}
			res.Body.Close()
			if got := res.Header.Values("X-Robots-Tag"); len(got) != 1 || got[0] != "noindex, nofollow" {
				t.Errorf("BORGO_SECURITY_HEADERS=%q %s: X-Robots-Tag %q", headers, path, got)
			}
		}
		front.Close()
	}

	t.Setenv("BORGO_SECURITY_HEADERS", "")
	t.Setenv("BORGO_NOINDEX", "")
	cfg, err := securityFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	cfg.middleware(app).ServeHTTP(w, httptest.NewRequest("GET", "/robots.txt", nil))
	if w.Header().Get("X-Robots-Tag") != "" || !strings.Contains(w.Body.String(), "Allow: /") {
		t.Errorf("unset: %v %q", w.Header(), w.Body)
	}
}

func TestNoindexRobotsTurnsEveryCrawlerAway(t *testing.T) {
	t.Setenv("BORGO_SECURITY_HEADERS", "")
	t.Setenv("BORGO_NOINDEX", "1")
	cfg, err := securityFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	reached := ""
	h := cfg.middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached = r.Method + " " + r.URL.Path
		w.Write([]byte("the app's own"))
	}))
	for _, target := range []string{"/robots.txt", "/robots.txt?from=crawler"} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
		if w.Code != 200 || w.Body.String() != "User-agent: *\nDisallow: /\n" || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/plain") {
			t.Errorf("GET %s: %d %q %v", target, w.Code, w.Body, w.Header())
		}
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("HEAD", "/robots.txt", nil))
	if w.Code != 200 || w.Body.Len() != 0 || w.Header().Get("Content-Length") != "26" {
		t.Errorf("HEAD: %d %q %v", w.Code, w.Body, w.Header())
	}
	if reached != "" {
		t.Errorf("the app answered %s", reached)
	}
	for _, other := range []string{"/robots.txt/", "/public/robots.txt", "/robots.txt.bak"} {
		reached = ""
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", other, nil))
		if reached != "GET "+other {
			t.Errorf("%s did not reach the app", other)
		}
	}
	reached = ""
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", "/robots.txt", nil))
	if reached != "POST /robots.txt" {
		t.Errorf("a post to /robots.txt is the app's to answer: %q", reached)
	}
}

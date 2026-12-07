package borgo

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"net/http/httputil"
	"net/textproto"
	"net/url"
	"testing"
)

// the render service's early hints reach the public port through a reverse
// proxy, which empties the header map once it has passed a 1xx on
func TestSecurityHeadersSurviveAnEarlyHintPassedOn(t *testing.T) {
	t.Setenv("BORGO_SECURITY_HEADERS", "")
	t.Setenv("BORGO_CSP", "")
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Link", "</a.css>; rel=preload; as=style")
		w.WriteHeader(http.StatusEarlyHints)
		w.Header().Set("Content-Type", "text/html")
		w.WriteHeader(http.StatusOK)
		w.Write([]byte("<html>"))
	}))
	defer upstream.Close()
	target, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := securityFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	inProcess := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Link", "</a.css>; rel=preload; as=style")
		w.WriteHeader(http.StatusEarlyHints)
		w.Header().Set("Content-Type", "text/html")
		w.Write([]byte("<html>"))
	})
	for name, h := range map[string]http.Handler{"proxied": httputil.NewSingleHostReverseProxy(target), "in process": inProcess} {
		front := httptest.NewServer(cfg.middleware(h))
		hints := 0
		ctx := httptrace.WithClientTrace(context.Background(), &httptrace.ClientTrace{
			Got1xxResponse: func(code int, header textproto.MIMEHeader) error {
				if code == http.StatusEarlyHints && header.Get("Link") != "" {
					hints++
				}
				return nil
			},
		})
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, front.URL, nil)
		res, err := http.DefaultClient.Do(req)
		front.Close()
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if hints != 1 {
			t.Errorf("%s: %d early hints with their link", name, hints)
		}
		if res.Header.Get("X-Content-Type-Options") != "nosniff" || res.Header.Get("Content-Security-Policy") != cspDefault {
			t.Errorf("%s: the response lost its headers: %v", name, res.Header)
		}
	}
}

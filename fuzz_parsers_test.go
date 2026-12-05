package borgo

import (
	"bytes"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

// FuzzClientAddress: the address a rate limit is keyed on. Whatever the
// headers say, the answer is the peer or an address that was written in
// X-Forwarded-For - never text that is not an address, and never a header's
// word when the peer is not a proxy this server believes.
func FuzzClientAddress(f *testing.F) {
	f.Add("203.0.113.9:4000", "198.51.100.7", "")
	f.Add("10.0.0.2:4000", "198.51.100.7, 10.0.0.3", "")
	f.Add("10.0.0.2:4000", "198.51.100.7", "203.0.113.5, 10.0.0.9")
	f.Add("10.0.0.2:4000", "not an address, 10.0.0.3", "")
	f.Add("[::1]:4000", " , ,2001:db8::1 ,", "")
	f.Add("10.0.0.2", "::ffff:10.0.0.1", "")
	f.Add("", "", "")
	// found by the fuzzer in ci: a hop written with a port, and an empty one
	f.Add("10.0.0.2:4000", "0", "0.0.0.0:")
	f.Add("10.0.0.2:4000", "198.51.100.7:51234", "")
	_, private, _ := net.ParseCIDR("10.0.0.0/8")
	_, loopback, _ := net.ParseCIDR("::1/128")
	trusted := []*net.IPNet{private, loopback}
	f.Fuzz(func(t *testing.T, remote, first, second string) {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.RemoteAddr = remote
		if first != "" {
			r.Header.Add("X-Forwarded-For", first)
		}
		if second != "" {
			r.Header.Add("X-Forwarded-For", second)
		}
		peer, _, err := net.SplitHostPort(remote)
		if err != nil {
			peer = remote
		}
		got := clientAddress(r, trusted)
		if got == peer {
			return
		}
		if !peerTrusted(remote, trusted) {
			t.Fatalf("peer %q is not trusted and %q was believed from a header", remote, got)
		}
		if net.ParseIP(got) == nil {
			t.Fatalf("%q is not an address", got)
		}
		if peerTrusted(got, trusted) {
			t.Fatalf("%q is one of the proxies, not who they forwarded for", got)
		}
		written := false
		for _, hop := range strings.Split(first+","+second, ",") {
			hop = strings.TrimSpace(hop)
			// a gateway may write the client with its port, and it is read
			// as that client
			if host, _, err := net.SplitHostPort(hop); err == nil {
				hop = host
			}
			if hop == got {
				written = true
			}
		}
		if !written {
			t.Fatalf("%q is in no X-Forwarded-For line (%q, %q)", got, first, second)
		}
	})
}

// FuzzCanonicalPath: the form the cache keys on and the front redirects to.
// For a path the server accepts - one whose escapes are well formed; the
// others are refused before any handler - it is a fixed point, so a redirect
// to it is the last one; it is rooted; and no ".." is left to climb with.
func FuzzCanonicalPath(f *testing.F) {
	for _, seed := range []string{
		"/", "", "/news/", "//a///b", "/a/./b/../c", "/%77", "/%2f", "/%2F%2e%2e", "/a%20b", "/%25%37%37",
		"/../..", "/x/..", "/%E2%82%AC", "/.%2e/", "/a/%2E%2E/b",
	} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, p string) {
		once := canonicalPath(p)
		if _, err := url.PathUnescape(p); err != nil {
			return // never reaches a handler; must only not panic
		}
		if twice := canonicalPath(once); twice != once {
			t.Fatalf("not a fixed point: %q -> %q -> %q", p, once, twice)
		}
		if !strings.HasPrefix(p, "/") {
			return
		}
		if !strings.HasPrefix(once, "/") {
			t.Fatalf("%q left the root: %q", p, once)
		}
		for _, segment := range strings.Split(once, "/") {
			if segment == ".." || segment == "." {
				t.Fatalf("%q keeps a dot segment: %q", p, once)
			}
		}
		if once != "/" && strings.HasSuffix(once, "/") {
			t.Fatalf("%q keeps its trailing slash: %q", p, once)
		}
	})
}

// FuzzHiddenAssetGuards: the two checks that keep dotfiles out of what
// public/ serves. Between them no path gets through with a segment that
// starts with a dot, .well-known as the first directory excepted.
func FuzzHiddenAssetGuards(f *testing.F) {
	for _, seed := range []string{
		"/.env", "/a/.git/config", "/.well-known/acme-challenge/x", "/.well-known", "/a/.well-known/x",
		"/.Well-Known/x", "/a/b.c", "/a/..b/c", "/", "//.x//", "/a/.x/",
	} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, p string) {
		if !strings.HasPrefix(p, "/") || isHiddenAsset(p) || inHiddenDirectory(p) {
			return
		}
		segments := strings.Split(p, "/")
		for i := 1; i < len(segments); i++ {
			if !strings.HasPrefix(segments[i], ".") {
				continue
			}
			if i == 1 && segments[i] == ".well-known" && i < len(segments)-1 {
				continue
			}
			t.Fatalf("%q is served with the hidden segment %q", p, segments[i])
		}
	})
}

// FuzzBindMultipart: arbitrary bytes as a multipart body, under arbitrary
// limits. It decodes or it refuses; it does not panic, and what it refuses
// it does not half-return as files.
func FuzzBindMultipart(f *testing.F) {
	const boundary = "borgofuzz"
	body := func(parts string) []byte { return []byte(strings.ReplaceAll(parts, "\n", "\r\n")) }
	f.Add("multipart/form-data; boundary="+boundary, body("--borgofuzz\nContent-Disposition: form-data; name=\"note\"\n\nhello\n--borgofuzz--\n"), int64(1<<20))
	f.Add("multipart/form-data; boundary="+boundary, body("--borgofuzz\nContent-Disposition: form-data; name=\"file\"; filename=\"a.txt\"\nContent-Type: text/plain\n\nbytes\n--borgofuzz--\n"), int64(1<<20))
	f.Add("multipart/form-data; boundary="+boundary, body("--borgofuzz\nContent-Disposition: form-data; name=\"count\"\n\nnot a number\n--borgofuzz--\n"), int64(0))
	f.Add("multipart/form-data; boundary="+boundary, body("--borgofuzz\nContent-Disposition: form-data; name=\"extras\"; filename=\"../../x\"\n\n1\n--borgofuzz\nContent-Disposition: form-data; name=\"extras\"; filename=\"\"\n\n2\n--borgofuzz--\n"), int64(16))
	f.Add("multipart/form-data", []byte("--\r\n"), int64(-1))
	f.Add("multipart/form-data; boundary=", []byte{}, int64(1))
	f.Add("application/json", []byte(`{"note":"x"}`), int64(64))
	f.Fuzz(func(t *testing.T, ct string, raw []byte, limit int64) {
		r := httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(raw))
		if ct != "" {
			r.Header.Set("Content-Type", ct)
		}
		got, err := BindMultipartMax[attachment](r, limit)
		if err == nil {
			return
		}
		if got.Cover != nil || len(got.Extras) != 0 || len(got.Tags) != 0 {
			t.Fatalf("refused with %v, and returned part of the form: %+v", err, got)
		}
	})
}

package borgo

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// The pictures of other sites: what /_image fetches, and above all what it
// does not. Every other site here is a listener on 127.0.0.1 that the tests
// made; the names that lead to it are answered by a resolver of the tests'.

// remoteFixture is /_image with a list of other sites, a resolver that
// answers what the test says, and leave to fetch from this machine for the
// names the test lists - the one thing production never has
type remoteFixture struct {
	ri    *runtimeImages
	names map[string][]netip.Addr
	local map[string]bool
	mu    sync.Mutex
	// every lookup made, and every address a connection was opened to
	lookups []string
}

func newRemoteFixture(t testing.TB, patterns ...remotePattern) *remoteFixture {
	t.Helper()
	settings := testImageSettings()
	settings.Remote = &imageRemoteSettings{Patterns: patterns, MaxBytes: 1 << 20, Timeout: 5, Revalidate: 3600}
	ri, _ := newTestImages(t, settings, nil, ImageAccess{})
	f := &remoteFixture{ri: ri, names: map[string][]netip.Addr{}, local: map[string]bool{}}
	ri.remote.lookup = func(_ context.Context, host string) ([]netip.Addr, error) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.lookups = append(f.lookups, host)
		addrs, ok := f.names[host]
		if !ok {
			return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
		}
		return addrs, nil
	}
	production := ri.remote.allowAddr
	ri.remote.allowAddr = func(host string, addr netip.Addr) bool {
		if f.local[host] && addr.Unmap().IsLoopback() {
			return true
		}
		return production(host, addr)
	}
	return f
}

// site starts a listener of the tests' own and names it host: the pattern
// that allows it is returned, for the fixture's list
func remoteSite(t testing.TB, host string, handler http.Handler) (remotePattern, *httptest.Server) {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	u, _ := url.Parse(srv.URL)
	port, _ := strconv.Atoi(u.Port())
	return remotePattern{Protocol: "http", Hostname: host, Port: port, Pathname: "/"}, srv
}

func (f *remoteFixture) point(host string, local bool, addrs ...string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.names[host] = nil
	for _, a := range addrs {
		f.names[host] = append(f.names[host], netip.MustParseAddr(a))
	}
	f.local[host] = local
}

func remoteQuery(src string, width int) string { return imageQuery(src, width, "") }

func servePicture(body []byte) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/jpeg")
		w.Write(body)
	})
}

func TestRemoteAddressesNeverFetchedFrom(t *testing.T) {
	blocked := []string{
		"127.0.0.1", "127.8.9.10", "0.0.0.0", "0.1.2.3", "10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.254", "192.168.1.1",
		"169.254.169.254", "169.254.0.1", "100.64.0.1", "100.127.255.254", "192.0.0.8", "192.0.2.1", "198.18.0.1", "198.51.100.7", "203.0.113.9",
		"224.0.0.1", "239.255.255.250", "240.0.0.1", "255.255.255.255",
		"::", "::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::ffff:192.168.0.1",
		"64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "64:ff9b:1::1", "2002:7f00:1::1", "2002:a9fe:a9fe::1", "2001::1", "2001:db8::1",
		"fc00::1", "fd00:ec2::254", "fe80::1", "fec0::1", "ff02::1", "100::1",
	}
	for _, a := range blocked {
		if remoteAddrAllowed(netip.MustParseAddr(a)) {
			t.Errorf("%s is fetched from", a)
		}
	}
	if remoteAddrAllowed(netip.MustParseAddr("fe80::1%eth0")) {
		t.Error("an address with a zone is fetched from")
	}
	for _, a := range []string{"1.1.1.1", "93.184.216.34", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "::ffff:93.184.216.34"} {
		if !remoteAddrAllowed(netip.MustParseAddr(a)) {
			t.Errorf("%s, a public address, is refused", a)
		}
	}
}

func TestRemoteSrcHasOneSpelling(t *testing.T) {
	taken := []string{
		"https://media.example.com/a.jpg",
		"https://media.example.com/",
		"https://media.example.com/uploads/2026/a%20b.jpg",
		"https://media.example.com:8443/a.jpg",
		"http://media.example.com/a.jpg",
		"http://media.example.com:8080/a.jpg",
		"https://media.example.com/a.jpg?v=3&sig=a%2Bb",
		"https://93.184.216.34/a.jpg",
		"https://[2606:4700::1111]/a.jpg",
		"https://xn--bcher-kva.example/a.jpg",
		"https://media.example.com/%C3%A9t%C3%A9.jpg",
	}
	for _, src := range taken {
		u, err := parseRemoteSrc(src)
		if err != nil {
			t.Errorf("%s is refused", src)
			continue
		}
		if u.String() != src {
			t.Errorf("%s is read back as %s", src, u.String())
		}
	}
	refused := []string{
		"", "media.example.com/a.jpg", "//media.example.com/a.jpg", "ftp://media.example.com/a.jpg", "file:///etc/passwd", "gopher://media.example.com/",
		"HTTPS://media.example.com/a.jpg", "https://MEDIA.example.com/a.jpg", "https://media.example.com",
		"https://user@media.example.com/a.jpg", "https://user:pw@media.example.com/a.jpg", "https://media.example.com@evil.example/a.jpg",
		"https://media.example.com:443/a.jpg", "http://media.example.com:80/a.jpg", "https://media.example.com:/a.jpg", "https://media.example.com:08443/a.jpg",
		"https://media.example.com:99999/a.jpg", "https://media.example.com:0/a.jpg",
		"https://media.example.com./a.jpg", "https://media..example.com/a.jpg", "https://-media.example.com/a.jpg", "https://media_x.example.com/a.jpg",
		"https://bücher.example/a.jpg", "https://media.example.com/a.jpg#x", "https://media.example.com/a b.jpg",
		"https://media.example.com/../etc/passwd", "https://media.example.com/a/./b.jpg", "https://media.example.com/a/..",
		"https://media.example.com/a%2Fb.jpg", "https://media.example.com/a%5Cb.jpg", "https://media.example.com/%2E%2E/a.jpg", "https://media.example.com/%2e%2e/a.jpg",
		"https://media.example.com/a%00.jpg", "https://media.example.com/a%0Ab.jpg", "https://media.example.com/%41.jpg", "https://media.example.com/a%zz.jpg",
		"https://media.example.com/a%2", "https://media.example.com/a\\b.jpg", "https://media.example.com\\@evil.example/a.jpg",
		"https://media.example.com/a.jpg?x=\"", "https://media.example.com/a<b.jpg",
		// the spellings of an address that some resolvers take for 127.0.0.1
		"http://127.1/a.jpg", "http://0x7f.0.0.1/a.jpg", "http://2130706433/a.jpg", "http://017700000001/a.jpg", "http://0177.0.0.1/a.jpg", "http://127.0.0.1./a.jpg",
		"http://[::ffff:7f00:1]/a.jpg", "http://[0:0:0:0:0:0:0:1]/a.jpg", "http://[::1%25eth0]/a.jpg", "http://[::1/a.jpg", "http://localhost.:80/a.jpg",
		"https://intranet/a.jpg",
	}
	for _, src := range refused {
		if u, err := parseRemoteSrc(src); err == nil {
			t.Errorf("%q is taken, as %s", src, u.String())
		}
	}
}

func TestRemotePatternIsNoWiderThanItIsWritten(t *testing.T) {
	must := func(src string) remoteURL {
		u, err := parseRemoteSrc(src)
		if err != nil {
			t.Fatalf("%s: %v", src, err)
		}
		return u
	}
	exact := remotePattern{Protocol: "https", Hostname: "media.example.com", Pathname: "/uploads"}
	for src, want := range map[string]bool{
		"https://media.example.com/uploads/a.jpg":         true,
		"https://media.example.com/uploads":               true,
		"https://media.example.com/uploads-private/a.jpg": false,
		"https://media.example.com/a.jpg":                 false,
		"http://media.example.com/uploads/a.jpg":          false,
		"https://media.example.com:8443/uploads/a.jpg":    false,
		"https://media.example.com.evil.example/uploads/": false,
		"https://evil-media.example.com/uploads/a.jpg":    false,
		"https://x.media.example.com/uploads/a.jpg":       false,
		"https://media.example.com/uploads/a.jpg?w=1":     false,
	} {
		if got := exact.matches(must(src)); got != want {
			t.Errorf("%s: allowed %v, want %v", src, got, want)
		}
	}
	wild := remotePattern{Protocol: "https", Hostname: "*.example.com", Pathname: "/", Query: true}
	for src, want := range map[string]bool{
		"https://a.example.com/a.jpg":          true,
		"https://a.b.example.com/a.jpg?x=1":    true,
		"https://example.com/a.jpg":            false,
		"https://evilexample.com/a.jpg":        false,
		"https://example.com.evil.example/a":   false,
		"https://a.example.com.evil.example/a": false,
		"https://93.184.216.34/a.jpg":          false,
	} {
		if got := wild.matches(must(src)); got != want {
			t.Errorf("%s: allowed %v, want %v", src, got, want)
		}
	}
}

func TestRemoteSettingsRefuseAListWiderThanASite(t *testing.T) {
	base := imageRemoteSettings{MaxBytes: 1 << 20, Timeout: 5, Revalidate: 60}
	for _, p := range []remotePattern{
		{Protocol: "https", Hostname: "*.com", Pathname: "/"},
		{Protocol: "https", Hostname: "*", Pathname: "/"},
		{Protocol: "https", Hostname: "*.*.example.com", Pathname: "/"},
		{Protocol: "https", Hostname: "", Pathname: "/"},
		{Protocol: "ftp", Hostname: "media.example.com", Pathname: "/"},
		{Protocol: "https", Hostname: "Media.example.com", Pathname: "/"},
		{Protocol: "https", Hostname: "media.example.com", Pathname: "uploads"},
		{Protocol: "https", Hostname: "*.1.2.3", Pathname: "/"},
	} {
		s := base
		s.Patterns = []remotePattern{p}
		if err := s.check("images.json"); err == nil {
			t.Errorf("%+v is taken", p)
		}
	}
	s := base
	if err := s.check("images.json"); err == nil {
		t.Error("an empty list is taken")
	}
}

func TestImageIsNoProxy(t *testing.T) {
	var hits atomic.Int32
	count := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Write(jpegOf(t, photo(80, 60, 255)))
	})
	listed, _ := remoteSite(t, "media.test", count)
	other, otherSrv := remoteSite(t, "other.test", count)
	f := newRemoteFixture(t, listed)
	f.point("media.test", true, "127.0.0.1")
	f.point("other.test", true, "127.0.0.1")
	port := strconv.Itoa(other.Port)
	for _, src := range []string{
		"http://other.test:" + port + "/a.jpg",
		otherSrv.URL + "/a.jpg",
		"http://media.test/a.jpg",
		"https://media.test:" + strconv.Itoa(listed.Port) + "/a.jpg",
		"http://media.test.other.test:" + strconv.Itoa(listed.Port) + "/a.jpg",
		"http://media.test:" + strconv.Itoa(listed.Port) + "/a.jpg?x=1",
	} {
		if rec := getImage(f.ri, remoteQuery(src, 64)); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", src, rec.Code, rec.Body.String())
		}
	}
	if hits.Load() != 0 {
		t.Fatalf("an address off the list was asked %d times", hits.Load())
	}
	if len(f.lookups) != 0 {
		t.Fatalf("a name off the list was resolved: %v", f.lookups)
	}
	// and an app that lists nothing fetches nothing, as in 1.x
	plain, _ := newTestImages(t, testImageSettings(), nil, ImageAccess{})
	if rec := getImage(plain, remoteQuery("http://media.test:"+strconv.Itoa(listed.Port)+"/a.jpg", 64)); rec.Code != http.StatusBadRequest {
		t.Fatalf("no list: %d", rec.Code)
	}
}

func TestRemotePictureIsFetchedResizedAndAnsweredAsTheFrontsOwn(t *testing.T) {
	var seen http.Header
	pattern, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = r.Header.Clone()
		// everything the other site says of itself, none of which may reach the visitor
		w.Header().Set("Content-Type", "text/html")
		w.Header().Set("Set-Cookie", "tracker=1")
		w.Header().Set("Content-Disposition", `attachment; filename="x.exe"`)
		w.Header().Set("X-Powered-By", "elsewhere")
		w.Header().Set("Link", `<https://evil.example/x.js>; rel=preload`)
		w.Header().Set("Refresh", "0; url=https://evil.example/")
		w.Write(jpegOf(t, photo(400, 300, 255)))
	}))
	f := newRemoteFixture(t, pattern)
	f.point("media.test", true, "127.0.0.1")
	src := "http://media.test:" + strconv.Itoa(pattern.Port) + "/uploads/a.jpg"
	rec := getImage(f.ri, remoteQuery(src, 128), "Cookie", "borgo_session=secret", "Authorization", "Bearer secret", "X-Forwarded-For", "9.9.9.9", "Referer", "https://app.example/private")
	if rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	if got := decoded(t, rec).Bounds().Dx(); got != 128 {
		t.Fatalf("width %d", got)
	}
	h := rec.Header()
	if h.Get("Content-Type") != "image/jpeg" || h.Get("X-Content-Type-Options") != "nosniff" || h.Get("Content-Security-Policy") != "default-src 'none'; sandbox" {
		t.Fatalf("headers: %v", h)
	}
	for _, name := range []string{"Set-Cookie", "Content-Disposition", "X-Powered-By", "Link", "Refresh"} {
		if h.Get(name) != "" {
			t.Errorf("the other site's %s reached the visitor: %q", name, h.Get(name))
		}
	}
	// and nothing of the visitor reached the other site
	for _, name := range []string{"Cookie", "Authorization", "X-Forwarded-For", "Referer", "Forwarded"} {
		if seen.Get(name) != "" {
			t.Errorf("the visitor's %s reached the other site: %q", name, seen.Get(name))
		}
	}
	if !strings.HasPrefix(seen.Get("User-Agent"), "borgo-image/") || seen.Get("Accept-Encoding") != "identity" {
		t.Errorf("the fetch said %v", seen)
	}
}

func TestRemoteNameThatResolvesInsideIsRefused(t *testing.T) {
	var hits atomic.Int32
	pattern, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Write(jpegOf(t, photo(80, 60, 255)))
	}))
	port := strconv.Itoa(pattern.Port)
	for name, addrs := range map[string][]string{
		"loopback":         {"127.0.0.1"},
		"private":          {"10.0.0.5"},
		"metadata":         {"169.254.169.254"},
		"mapped loopback":  {"::ffff:127.0.0.1"},
		"ipv6 loopback":    {"::1"},
		"cgnat":            {"100.64.0.1"},
		"unspecified":      {"0.0.0.0"},
		"public and local": {"93.184.216.34", "127.0.0.1"},
		"nat64 loopback":   {"64:ff9b::7f00:1"},
	} {
		t.Run(name, func(t *testing.T) {
			f := newRemoteFixture(t, pattern)
			// the name is on the list, and production's rule for addresses stands: no leave for this machine
			f.point("media.test", false, addrs...)
			rec := getImage(f.ri, remoteQuery("http://media.test:"+port+"/a.jpg", 64))
			if rec.Code != http.StatusBadGateway {
				t.Fatalf("%d %s", rec.Code, rec.Body.String())
			}
			if strings.Contains(rec.Body.String(), "127.") || strings.Contains(rec.Body.String(), "10.0") || strings.Contains(rec.Body.String(), "169.254") {
				t.Fatalf("the refusal tells the visitor the address: %s", rec.Body.String())
			}
			if rec.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("a refusal is cacheable: %v", rec.Header())
			}
		})
	}
	if hits.Load() != 0 {
		t.Fatalf("a listener on this machine was asked %d times", hits.Load())
	}
}

func TestRemoteAddressLiteralInsideIsRefusedEvenWhenListed(t *testing.T) {
	var hits atomic.Int32
	_, srv := remoteSite(t, "x", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits.Add(1) }))
	u, _ := url.Parse(srv.URL)
	port, _ := strconv.Atoi(u.Port())
	// a list that names 127.0.0.1 outright, served outside borgo dev
	f := newRemoteFixture(t, remotePattern{Protocol: "http", Hostname: "127.0.0.1", Port: port, Pathname: "/"}, remotePattern{Protocol: "http", Hostname: "localhost", Port: port, Pathname: "/"})
	f.point("localhost", false, "127.0.0.1")
	for _, src := range []string{srv.URL + "/a.jpg", "http://localhost:" + u.Port() + "/a.jpg"} {
		if rec := getImage(f.ri, remoteQuery(src, 64)); rec.Code != http.StatusBadRequest {
			t.Fatalf("%s in production: %d %s", src, rec.Code, rec.Body.String())
		}
	}
	if hits.Load() != 0 {
		t.Fatal("this machine was fetched from in production")
	}
}

func TestRemoteLoopbackPatternIsHonouredUnderDevAlone(t *testing.T) {
	pattern, srv := remoteSite(t, "127.0.0.1", servePicture(jpegOf(t, photo(80, 60, 255))))
	settings := testImageSettings()
	settings.Remote = &imageRemoteSettings{Patterns: []remotePattern{pattern}, MaxBytes: 1 << 20, Timeout: 5, Revalidate: 60}
	ri, _ := newTestImages(t, settings, nil, ImageAccess{})
	src := srv.URL + "/a.jpg"
	if rec := getImage(ri, remoteQuery(src, 64)); rec.Code != http.StatusBadRequest {
		t.Fatalf("production: %d", rec.Code)
	}
	ri.remote.dev = true
	if rec := getImage(ri, remoteQuery(src, 64)); rec.Code != 200 {
		t.Fatalf("dev: %d %s", rec.Code, rec.Body.String())
	}
	// dev's leave is for a host written as this machine, not for a name that resolves to it
	named := remotePattern{Protocol: "http", Hostname: "media.test", Port: pattern.Port, Pathname: "/"}
	f := newRemoteFixture(t, named)
	f.ri.remote.dev = true
	f.point("media.test", false, "127.0.0.1")
	if rec := getImage(f.ri, remoteQuery("http://media.test:"+strconv.Itoa(pattern.Port)+"/a.jpg", 64)); rec.Code != http.StatusBadGateway {
		t.Fatalf("a name resolving to this machine under dev: %d", rec.Code)
	}
}

// the connection goes to the address that was checked: the resolver is asked
// once per connection, and what it would say a second time is never used
func TestRemoteConnectsToTheAddressItChecked(t *testing.T) {
	pattern, _ := remoteSite(t, "media.test", servePicture(jpegOf(t, photo(80, 60, 255))))
	f := newRemoteFixture(t, pattern)
	var asked atomic.Int32
	f.ri.remote.lookup = func(_ context.Context, host string) ([]netip.Addr, error) {
		// the first answer is the fixture, checked and allowed by the test;
		// every later one is the metadata service
		if asked.Add(1) == 1 {
			return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
		}
		return []netip.Addr{netip.MustParseAddr("169.254.169.254")}, nil
	}
	f.local["media.test"] = true
	port := strconv.Itoa(pattern.Port)
	if rec := getImage(f.ri, remoteQuery("http://media.test:"+port+"/a.jpg", 64)); rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	if asked.Load() != 1 {
		t.Fatalf("the name was resolved %d times for one connection", asked.Load())
	}
	// a second picture on a new connection: the resolver now answers the
	// metadata service, and that is what is checked - and refused
	f.ri.remote.client.CloseIdleConnections()
	if rec := getImage(f.ri, remoteQuery("http://media.test:"+port+"/b.jpg", 64)); rec.Code != http.StatusBadGateway {
		t.Fatalf("rebound name: %d %s", rec.Code, rec.Body.String())
	}
}

// the socket itself refuses an address the policy does not allow, whatever
// the code above it believed
func TestRemoteDialControlRefusesThisMachine(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	accepted := make(chan struct{}, 1)
	go func() {
		if c, err := ln.Accept(); err == nil {
			accepted <- struct{}{}
			c.Close()
		}
	}()
	settings := testImageSettings()
	settings.Remote = &imageRemoteSettings{Patterns: []remotePattern{{Protocol: "http", Hostname: "media.test", Pathname: "/"}}, MaxBytes: 1 << 20, Timeout: 5, Revalidate: 60}
	ri, _ := newTestImages(t, settings, nil, ImageAccess{})
	// production's policy, with an address literal: no resolver to blame
	conn, err := ri.remote.dial(context.Background(), "tcp", ln.Addr().String())
	if err == nil {
		conn.Close()
		t.Fatal("a connection to this machine was made")
	}
	select {
	case <-accepted:
		t.Fatal("the listener was reached")
	case <-time.After(100 * time.Millisecond):
	}
}

func TestRemoteRedirects(t *testing.T) {
	picture := jpegOf(t, photo(80, 60, 255))
	var elsewhereHits, insideHits atomic.Int32
	elsewhere, _ := remoteSite(t, "elsewhere.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		elsewhereHits.Add(1)
		w.Write(picture)
	}))
	inside, _ := remoteSite(t, "inside.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		insideHits.Add(1)
		w.Write(picture)
	}))
	var cdnPort, mediaPort int
	cdn, _ := remoteSite(t, "cdn.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("If-None-Match") != "" || r.Header.Get("Cookie") != "" {
			t.Errorf("a redirect carried %v", r.Header)
		}
		w.Write(picture)
	}))
	cdnPort = cdn.Port
	media, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/to-cdn.jpg":
			http.Redirect(w, r, fmt.Sprintf("http://cdn.test:%d/final.jpg", cdnPort), http.StatusFound)
		case "/off-list.jpg":
			http.Redirect(w, r, fmt.Sprintf("http://elsewhere.test:%d/a.jpg", elsewhere.Port), http.StatusFound)
		case "/inside.jpg":
			http.Redirect(w, r, fmt.Sprintf("http://inside.test:%d/a.jpg", inside.Port), http.StatusFound)
		case "/metadata.jpg":
			http.Redirect(w, r, "http://169.254.169.254/latest/meta-data/", http.StatusFound)
		case "/file.jpg":
			http.Redirect(w, r, "file:///etc/passwd", http.StatusFound)
		case "/user.jpg":
			http.Redirect(w, r, fmt.Sprintf("http://media.test:%d@elsewhere.test:%d/a.jpg", mediaPort, elsewhere.Port), http.StatusFound)
		case "/query.jpg":
			http.Redirect(w, r, fmt.Sprintf("http://cdn.test:%d/final.jpg?sig=1", cdnPort), http.StatusFound)
		default:
			// /loop/n -> /loop/n+1, without end
			n, _ := strconv.Atoi(strings.TrimPrefix(r.URL.Path, "/loop/"))
			http.Redirect(w, r, "/loop/"+strconv.Itoa(n+1), http.StatusFound)
		}
	}))
	mediaPort = media.Port
	f := newRemoteFixture(t, media, cdn, inside)
	f.point("media.test", true, "127.0.0.1")
	f.point("cdn.test", true, "127.0.0.1")
	f.point("elsewhere.test", true, "127.0.0.1")
	// on the list, and resolving inside with no leave: what a redirect must not reach
	f.point("inside.test", false, "127.0.0.1")
	base := "http://media.test:" + strconv.Itoa(media.Port)
	if rec := getImage(f.ri, remoteQuery(base+"/to-cdn.jpg", 64)); rec.Code != 200 {
		t.Fatalf("a redirect to a listed address: %d %s", rec.Code, rec.Body.String())
	}
	for _, p := range []string{"/off-list.jpg", "/inside.jpg", "/metadata.jpg", "/file.jpg", "/user.jpg", "/query.jpg", "/loop/0"} {
		if rec := getImage(f.ri, remoteQuery(base+p, 64)); rec.Code != http.StatusBadGateway {
			t.Errorf("%s: %d %s", p, rec.Code, rec.Body.String())
		}
	}
	if elsewhereHits.Load() != 0 || insideHits.Load() != 0 {
		t.Fatalf("a redirect reached off the list (%d) or inside (%d)", elsewhereHits.Load(), insideHits.Load())
	}
}

func TestRemoteRedirectsAreCapped(t *testing.T) {
	var hops atomic.Int32
	pattern, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := hops.Add(1)
		http.Redirect(w, r, "/hop/"+strconv.Itoa(int(n)), http.StatusFound)
	}))
	f := newRemoteFixture(t, pattern)
	f.point("media.test", true, "127.0.0.1")
	rec := getImage(f.ri, remoteQuery("http://media.test:"+strconv.Itoa(pattern.Port)+"/a.jpg", 64))
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("%d", rec.Code)
	}
	if got := hops.Load(); got != maxRemoteRedirects+1 {
		t.Fatalf("%d requests for one picture, want the first and %d redirects", got, maxRemoteRedirects)
	}
}

func TestRemoteHTTPSIsVerifiedAndNotDowngraded(t *testing.T) {
	picture := jpegOf(t, photo(80, 60, 255))
	var plainHits atomic.Int32
	plain := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		plainHits.Add(1)
		w.Write(picture)
	}))
	defer plain.Close()
	plainURL, _ := url.Parse(plain.URL)
	secure := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/down.jpg" {
			http.Redirect(w, r, "http://example.com:"+plainURL.Port()+"/a.jpg", http.StatusFound)
			return
		}
		w.Write(picture)
	}))
	defer secure.Close()
	secureURL, _ := url.Parse(secure.URL)
	port, _ := strconv.Atoi(secureURL.Port())
	// httptest's certificate names example.com
	f := newRemoteFixture(t, remotePattern{Protocol: "https", Hostname: "example.com", Port: port, Pathname: "/"})
	f.point("example.com", true, "127.0.0.1")
	src := "https://example.com:" + secureURL.Port()
	// a certificate nobody vouches for is no picture
	if rec := getImage(f.ri, remoteQuery(src+"/untrusted.jpg", 64)); rec.Code != http.StatusBadGateway {
		t.Fatalf("an unverified certificate: %d", rec.Code)
	}
	pool := x509.NewCertPool()
	pool.AddCert(secure.Certificate())
	f.ri.remote.client.Transport.(*http.Transport).TLSClientConfig.RootCAs = pool
	if rec := getImage(f.ri, remoteQuery(src+"/a.jpg", 64)); rec.Code != 200 {
		t.Fatalf("https: %d %s", rec.Code, rec.Body.String())
	}
	// https that redirects to plain http of the same name: http is not on the list
	if rec := getImage(f.ri, remoteQuery(src+"/down.jpg", 64)); rec.Code != http.StatusBadGateway {
		t.Fatalf("a downgrade: %d", rec.Code)
	}
	if plainHits.Load() != 0 {
		t.Fatal("the plain listener was asked")
	}
}

// countedConn counts what is read off a connection
type countedConn struct {
	net.Conn
	read *atomic.Int64
}

func (c countedConn) Read(p []byte) (int, error) {
	n, err := c.Conn.Read(p)
	c.read.Add(int64(n))
	return n, err
}

func TestRemoteSizeAndTimeAreBounded(t *testing.T) {
	release := make(chan struct{})
	pattern, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/stated.jpg":
			// says what it is before a byte of it: refused there
			w.Header().Set("Content-Length", strconv.Itoa(8<<20))
			w.WriteHeader(200)
		case "/endless.jpg":
			// states no length and never ends
			chunk := bytes.Repeat([]byte{0xff}, 64<<10)
			for {
				if _, err := w.Write(chunk); err != nil {
					return
				}
				w.(http.Flusher).Flush()
			}
		case "/slow.jpg":
			w.WriteHeader(200)
			w.(http.Flusher).Flush()
			select {
			case <-release:
			case <-r.Context().Done():
			}
		case "/never.jpg":
			select {
			case <-release:
			case <-r.Context().Done():
			}
		}
	}))
	defer close(release)
	f := newRemoteFixture(t, pattern)
	f.point("media.test", true, "127.0.0.1")
	f.ri.remote.settings.MaxBytes = 256 << 10
	f.ri.remote.settings.Timeout = 1
	transport := f.ri.remote.client.Transport.(*http.Transport)
	transport.ResponseHeaderTimeout = time.Second
	// counted as this side reads it: what the other site has written also
	// fills the system's own buffers, which grow to megabytes by themselves
	var taken atomic.Int64
	dial := transport.DialContext
	transport.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := dial(ctx, network, addr)
		if err != nil {
			return nil, err
		}
		return countedConn{conn, &taken}, nil
	}
	base := "http://media.test:" + strconv.Itoa(pattern.Port)
	if rec := getImage(f.ri, remoteQuery(base+"/stated.jpg", 64)); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("a stated length past the limit: %d", rec.Code)
	}
	taken.Store(0)
	if rec := getImage(f.ri, remoteQuery(base+"/endless.jpg", 64)); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("a body past the limit: %d", rec.Code)
	}
	// read to the limit and not past it, but for the head, the chunks' own
	// lines, a buffer of net/http's, and the 256 KiB net/http itself reads of a
	// body that was closed, hoping to use its connection again
	time.Sleep(50 * time.Millisecond)
	if n := taken.Load(); n < 256<<10 || n > 2*256<<10+64<<10 {
		t.Fatalf("%d bytes were taken of a body limited to %d", n, 256<<10)
	}
	for _, p := range []string{"/slow.jpg", "/never.jpg"} {
		start := time.Now()
		rec := getImage(f.ri, remoteQuery(base+p, 64))
		if rec.Code != http.StatusGatewayTimeout {
			t.Fatalf("%s: %d %s", p, rec.Code, rec.Body.String())
		}
		if took := time.Since(start); took > 4*time.Second {
			t.Fatalf("%s held the request %v", p, took)
		}
	}
}

func TestRemoteBytesAreAPictureOrNothing(t *testing.T) {
	// a png that says it is 60000 x 60000: a few hundred bytes that ask for gigabytes
	var bomb bytes.Buffer
	bomb.Write(pngHeader(60000, 60000))
	svg := `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script></svg>`
	var zipped bytes.Buffer
	zw := gzip.NewWriter(&zipped)
	zw.Write(jpegOf(t, photo(80, 60, 255)))
	zw.Close()
	pattern, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/bomb.png":
			w.Header().Set("Content-Type", "image/png")
			w.Write(bomb.Bytes())
		case "/drawing.png":
			// an svg that says it is a png
			w.Header().Set("Content-Type", "image/png")
			w.Write([]byte(svg))
		case "/page.jpg":
			w.Header().Set("Content-Type", "image/jpeg")
			w.Write([]byte("<!doctype html><script>alert(1)</script>"))
		case "/zipped.jpg":
			w.Header().Set("Content-Type", "image/jpeg")
			w.Header().Set("Content-Encoding", "gzip")
			w.Write(zipped.Bytes())
		case "/empty.jpg":
		case "/cut.jpg":
			w.Write(jpegOf(t, photo(80, 60, 255))[:40])
		case "/missing.jpg":
			http.NotFound(w, r)
		case "/broken.jpg":
			http.Error(w, "boom <script>", http.StatusInternalServerError)
		case "/partial.jpg":
			w.WriteHeader(http.StatusPartialContent)
			w.Write(jpegOf(t, photo(80, 60, 255)))
		}
	}))
	f := newRemoteFixture(t, pattern)
	f.point("media.test", true, "127.0.0.1")
	base := "http://media.test:" + strconv.Itoa(pattern.Port)
	for p, want := range map[string]int{
		"/bomb.png":    http.StatusRequestEntityTooLarge,
		"/drawing.png": http.StatusUnsupportedMediaType,
		"/page.jpg":    http.StatusUnsupportedMediaType,
		"/zipped.jpg":  http.StatusBadGateway,
		"/empty.jpg":   http.StatusUnsupportedMediaType,
		"/cut.jpg":     http.StatusUnsupportedMediaType,
		"/missing.jpg": http.StatusNotFound,
		"/broken.jpg":  http.StatusBadGateway,
		"/partial.jpg": http.StatusBadGateway,
	} {
		rec := getImage(f.ri, remoteQuery(base+p, 64))
		if rec.Code != want {
			t.Errorf("%s: %d, want %d (%s)", p, rec.Code, want, rec.Body.String())
		}
		if ct := rec.Header().Get("Content-Type"); ct != "text/plain; charset=utf-8" || rec.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("%s: a refusal of type %q", p, ct)
		}
		if strings.Contains(rec.Body.String(), "<") {
			t.Errorf("%s: the other site's words reached the visitor: %s", p, rec.Body.String())
		}
	}
	// nothing of what was refused is on the disk
	filepath.WalkDir(f.ri.cache.dir, func(p string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			t.Errorf("%s was kept", p)
		}
		return nil
	})
}

func TestRemoteCacheIsPerAddress(t *testing.T) {
	red := jpegOf(t, flat(80, 60, color.NRGBA{220, 20, 20, 255}))
	blue := jpegOf(t, flat(80, 60, color.NRGBA{20, 20, 220, 255}))
	a, _ := remoteSite(t, "a.test", servePicture(red))
	b, _ := remoteSite(t, "b.test", servePicture(blue))
	f := newRemoteFixture(t, a, b)
	f.point("a.test", true, "127.0.0.1")
	f.point("b.test", true, "127.0.0.1")
	srcA := "http://a.test:" + strconv.Itoa(a.Port) + "/logo.jpg"
	srcB := "http://b.test:" + strconv.Itoa(b.Port) + "/logo.jpg"
	// b first, twice, so that its copy is the one on disk when a is asked
	for range 2 {
		getImage(f.ri, remoteQuery(srcB, 64))
	}
	ra, rb := getImage(f.ri, remoteQuery(srcA, 64)), getImage(f.ri, remoteQuery(srcB, 64))
	if ra.Code != 200 || rb.Code != 200 {
		t.Fatalf("%d %d", ra.Code, rb.Code)
	}
	pa, pb := decoded(t, ra).At(30, 30), decoded(t, rb).At(30, 30)
	r1, _, b1, _ := pa.RGBA()
	r2, _, b2, _ := pb.RGBA()
	if r1 < b1 || b2 < r2 {
		t.Fatalf("one host's picture was answered for the other's: a=%v b=%v", pa, pb)
	}
	if ra.Header().Get("ETag") == rb.Header().Get("ETag") || ra.Header().Get("Surrogate-Key") == rb.Header().Get("Surrogate-Key") {
		t.Fatal("two addresses share an etag or a tag")
	}
	if rb.Header().Get("X-Borgo-Cache") != "HIT" {
		t.Fatalf("the second request was made again: %v", rb.Header())
	}
}

func TestRemoteIsFetchedOnceAndAgainWhenToldOrStale(t *testing.T) {
	var hits, conditional atomic.Int32
	body := atomic.Pointer[[]byte]{}
	first := jpegOf(t, flat(80, 60, color.NRGBA{220, 20, 20, 255}))
	second := jpegOf(t, flat(80, 60, color.NRGBA{20, 20, 220, 255}))
	body.Store(&first)
	pattern, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		etag := `"` + remoteVersion(*body.Load()) + `"`
		w.Header().Set("ETag", etag)
		if r.Header.Get("If-None-Match") == etag {
			conditional.Add(1)
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Write(*body.Load())
	}))
	f := newRemoteFixture(t, pattern)
	f.point("media.test", true, "127.0.0.1")
	now := time.Now()
	f.ri.remote.now = func() time.Time { return now }
	src := "http://media.test:" + strconv.Itoa(pattern.Port) + "/a.jpg"
	for _, w := range []int{64, 128, 256, 64, 128} {
		if rec := getImage(f.ri, remoteQuery(src, w)); rec.Code != 200 {
			t.Fatalf("%d", rec.Code)
		}
	}
	if hits.Load() != 1 {
		t.Fatalf("five sizes of one picture were %d fetches", hits.Load())
	}
	// past revalidate: asked again, by its etag, and still the same picture
	now = now.Add(2 * time.Hour)
	if rec := getImage(f.ri, remoteQuery(src, 64)); rec.Header().Get("X-Borgo-Cache") != "HIT" {
		t.Fatalf("an unchanged picture was made again: %v", rec.Header())
	}
	if hits.Load() != 2 || conditional.Load() != 1 {
		t.Fatalf("%d fetches, %d conditional", hits.Load(), conditional.Load())
	}
	// the picture changes at its address; nothing is asked until the app says so
	body.Store(&second)
	old := getImage(f.ri, remoteQuery(src, 64))
	if r, _, b, _ := decoded(t, old).At(30, 30).RGBA(); r < b {
		t.Fatal("the picture changed without a fetch")
	}
	if err := RevalidateImage(src); err != nil {
		t.Fatal(err)
	}
	// RevalidateImage reaches the live handler: here it is this one
	liveImages.Store(f.ri)
	defer liveImages.Store(nil)
	if err := RevalidateImage(src); err != nil {
		t.Fatal(err)
	}
	fresh := getImage(f.ri, remoteQuery(src, 64))
	if r, _, b, _ := decoded(t, fresh).At(30, 30).RGBA(); b < r {
		t.Fatal("RevalidateImage left the old picture")
	}
	if fresh.Header().Get("ETag") == old.Header().Get("ETag") {
		t.Fatal("a new picture under the old etag")
	}
	if err := RevalidateImage("https://MEDIA.test/a.jpg"); err == nil {
		t.Fatal("RevalidateImage took an address in another spelling")
	}
}

func TestRemoteFailureIsNotAskedAgainAtOnce(t *testing.T) {
	var hits atomic.Int32
	pattern, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		http.NotFound(w, r)
	}))
	f := newRemoteFixture(t, pattern)
	f.point("media.test", true, "127.0.0.1")
	now := time.Now()
	f.ri.remote.now = func() time.Time { return now }
	src := "http://media.test:" + strconv.Itoa(pattern.Port) + "/gone.jpg"
	for range 20 {
		if rec := getImage(f.ri, remoteQuery(src, 64)); rec.Code != http.StatusNotFound {
			t.Fatalf("%d", rec.Code)
		}
	}
	if hits.Load() != 1 {
		t.Fatalf("a picture that is not there was asked %d times", hits.Load())
	}
	now = now.Add(remoteFailureFor + time.Second)
	getImage(f.ri, remoteQuery(src, 64))
	if hits.Load() != 2 {
		t.Fatalf("after the wait: %d", hits.Load())
	}
}

func TestRemoteStaleIsKeptWhenTheSiteStopsAnswering(t *testing.T) {
	var down atomic.Bool
	pattern, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if down.Load() {
			http.Error(w, "down", http.StatusBadGateway)
			return
		}
		w.Write(jpegOf(t, photo(80, 60, 255)))
	}))
	f := newRemoteFixture(t, pattern)
	f.point("media.test", true, "127.0.0.1")
	now := time.Now()
	f.ri.remote.now = func() time.Time { return now }
	src := "http://media.test:" + strconv.Itoa(pattern.Port) + "/a.jpg"
	if rec := getImage(f.ri, remoteQuery(src, 64)); rec.Code != 200 {
		t.Fatal(rec.Code)
	}
	down.Store(true)
	now = now.Add(2 * time.Hour)
	if rec := getImage(f.ri, remoteQuery(src, 64)); rec.Code != 200 {
		t.Fatalf("the picture was lost with its site: %d", rec.Code)
	}
}

func TestRemoteFetchesPerHostAreBounded(t *testing.T) {
	var inFlight, peak atomic.Int32
	release := make(chan struct{})
	picture := jpegOf(t, photo(80, 60, 255))
	pattern, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := inFlight.Add(1)
		for {
			p := peak.Load()
			if n <= p || peak.CompareAndSwap(p, n) {
				break
			}
		}
		<-release
		inFlight.Add(-1)
		w.Write(picture)
	}))
	f := newRemoteFixture(t, pattern)
	f.point("media.test", true, "127.0.0.1")
	base := "http://media.test:" + strconv.Itoa(pattern.Port)
	const asked = remoteHostFetches + remoteHostQueue + 12
	codes := make(chan int, asked)
	var wg sync.WaitGroup
	for i := range asked {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes <- getImage(f.ri, remoteQuery(base+"/"+strconv.Itoa(i)+".jpg", 64)).Code
		}()
	}
	// those past the queue are answered at once
	busy := 0
	deadline := time.After(30 * time.Second)
	for busy < 12 {
		select {
		case code := <-codes:
			if code != http.StatusServiceUnavailable {
				t.Fatalf("answered %d while the host is held", code)
			}
			busy++
		case <-deadline:
			t.Fatalf("%d of 12 were refused past the queue", busy)
		}
	}
	close(release)
	wg.Wait()
	close(codes)
	for code := range codes {
		if code != 200 {
			t.Errorf("a queued fetch ended %d", code)
		}
	}
	if p := peak.Load(); p > remoteHostFetches {
		t.Fatalf("%d fetches at once from one host, over the %d allowed", p, remoteHostFetches)
	}
}

func TestRemoteOnePictureAskedByManyIsOneFetch(t *testing.T) {
	var hits atomic.Int32
	release := make(chan struct{})
	picture := jpegOf(t, photo(80, 60, 255))
	pattern, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		<-release
		w.Write(picture)
	}))
	f := newRemoteFixture(t, pattern)
	f.point("media.test", true, "127.0.0.1")
	src := "http://media.test:" + strconv.Itoa(pattern.Port) + "/a.jpg"
	var wg sync.WaitGroup
	for i := range 24 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if rec := getImage(f.ri, remoteQuery(src, []int{64, 128, 256}[i%3])); rec.Code != 200 {
				t.Errorf("%d", rec.Code)
			}
		}()
	}
	time.Sleep(200 * time.Millisecond)
	close(release)
	wg.Wait()
	if hits.Load() != 1 {
		t.Fatalf("%d fetches of one picture", hits.Load())
	}
}

func TestRemoteVariantsAreTheListsAlone(t *testing.T) {
	pattern, _ := remoteSite(t, "media.test", servePicture(jpegOf(t, photo(80, 60, 255))))
	f := newRemoteFixture(t, pattern)
	f.point("media.test", true, "127.0.0.1")
	src := "http://media.test:" + strconv.Itoa(pattern.Port) + "/a.jpg"
	enc := encodeURIComponent(src)
	for _, q := range []string{
		"src=" + enc + "&w=65",
		"src=" + enc + "&w=64&q=10",
		"src=" + enc + "&w=64&f=gif",
		"w=64&src=" + enc,
		"src=" + src + "&w=64",
		"src=" + strings.ToLower(enc) + "&w=64",
		"src=" + enc + "&w=64&src=" + enc,
	} {
		if rec := getImage(f.ri, q); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: %d", q, rec.Code)
		}
	}
}

func TestRemoteCacheStaysUnderItsBound(t *testing.T) {
	big := jpegOf(t, photo(900, 700, 255))
	pattern, _ := remoteSite(t, "media.test", servePicture(big))
	settings := testImageSettings()
	settings.CacheSize = 1 << 20
	settings.Remote = &imageRemoteSettings{Patterns: []remotePattern{pattern}, MaxBytes: 1 << 20, Timeout: 5, Revalidate: 3600}
	ri, _ := newTestImages(t, settings, nil, ImageAccess{})
	ri.remote.lookup = func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
	}
	ri.remote.allowAddr = func(string, netip.Addr) bool { return true }
	base := "http://media.test:" + strconv.Itoa(pattern.Port)
	for i := range 60 {
		if rec := getImage(ri, remoteQuery(base+"/"+strconv.Itoa(i)+".jpg", 640)); rec.Code != 200 {
			t.Fatalf("%d: %d %s", i, rec.Code, rec.Body.String())
		}
	}
	var onDisk int64
	filepath.WalkDir(ri.cache.dir, func(p string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			info, _ := d.Info()
			onDisk += info.Size()
		}
		return nil
	})
	if onDisk > settings.CacheSize {
		t.Fatalf("%d bytes kept of pictures of other sites, over the %d allowed", onDisk, settings.CacheSize)
	}
	if n := len(ri.remote.records); n > maxRemoteRecords {
		t.Fatalf("%d records", n)
	}
}

func TestRemoteFetchesAreCounted(t *testing.T) {
	pattern, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/gone.jpg" {
			http.NotFound(w, r)
			return
		}
		w.Write(jpegOf(t, photo(80, 60, 255)))
	}))
	f := newRemoteFixture(t, pattern)
	f.point("media.test", true, "127.0.0.1")
	base := "http://media.test:" + strconv.Itoa(pattern.Port)
	read := func(result string) int64 {
		for i, name := range remoteFetchResults {
			if name == result {
				return remoteFetchCounts[i].Load()
			}
		}
		t.Fatalf("no result %s", result)
		return 0
	}
	ok, gone, bytesBefore := read("ok"), read("not_found"), remoteFetchBytes.Load()
	getImage(f.ri, remoteQuery(base+"/a.jpg", 64))
	getImage(f.ri, remoteQuery(base+"/gone.jpg", 64))
	if read("ok") != ok+1 || read("not_found") != gone+1 || remoteFetchBytes.Load() <= bytesBefore {
		t.Fatalf("ok %d->%d, not_found %d->%d, bytes %d->%d", ok, read("ok"), gone, read("not_found"), bytesBefore, remoteFetchBytes.Load())
	}
	var b strings.Builder
	renderRemoteImageMetrics(&b)
	for _, want := range []string{`borgo_image_remote_fetches_total{result="ok"}`, `borgo_image_remote_fetches_total{result="refused"}`, "borgo_image_remote_bytes_total "} {
		if !strings.Contains(b.String(), want) {
			t.Errorf("/metrics has no %s:\n%s", want, b.String())
		}
	}
}

// a log line names the picture without its query, which may be a signature
func TestRemoteLogNamesNoQuery(t *testing.T) {
	u, err := parseRemoteSrc("https://media.example.com/a.jpg?X-Amz-Signature=secret")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(u.forLog(), "secret") || strings.Contains(u.forLog(), "?") {
		t.Fatalf("the log would say %s", u.forLog())
	}
}

func TestRemoteSettingsAreReadFromTheBuildsFile(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "images.json")
	write := func(remote string) {
		os.WriteFile(file, []byte(`{"widths":[64],"formats":[],"encoding":{"avif":{"quality":50,"effort":2},"webp":{"quality":75,"effort":4},"jpeg":{"quality":75,"effort":0},"png":{"quality":100,"effort":9}},"maxPixels":1000000,"cacheSize":1048576,"maxAge":60`+remote+`}`), 0o644)
	}
	write(`,"remote":{"patterns":[{"protocol":"https","hostname":"media.example.com","port":0,"pathname":"/","query":false}],"maxBytes":1048576,"timeout":10,"revalidate":3600}`)
	s, err := readImageSettings(file)
	if err != nil || s.Remote == nil || len(s.Remote.Patterns) != 1 {
		t.Fatalf("%v %+v", err, s)
	}
	write(``)
	if s, err := readImageSettings(file); err != nil || s.Remote != nil {
		t.Fatalf("no remote: %v %+v", err, s)
	}
	for _, bad := range []string{
		`,"remote":{"patterns":[],"maxBytes":1048576,"timeout":10,"revalidate":3600}`,
		`,"remote":{"patterns":[{"protocol":"https","hostname":"*.com","port":0,"pathname":"/"}],"maxBytes":1048576,"timeout":10,"revalidate":3600}`,
		`,"remote":{"patterns":[{"protocol":"https","hostname":"media.example.com","port":0,"pathname":"/"}],"maxBytes":1048576000,"timeout":10,"revalidate":3600}`,
		`,"remote":{"patterns":[{"protocol":"https","hostname":"media.example.com","port":0,"pathname":"/"}],"maxBytes":1048576,"timeout":0,"revalidate":3600}`,
	} {
		write(bad)
		if _, err := readImageSettings(file); err == nil {
			t.Errorf("%s is taken", bad)
		}
	}
}

func flat(w, h int, c color.NRGBA) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for i := 0; i < len(img.Pix); i += 4 {
		img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = c.R, c.G, c.B, c.A
	}
	return img
}

// the same addresses the TypeScript side is held to
// (packages/borgo/test/images-remote.test.ts): an address <Image> writes and
// /_image refuses is a picture that does not show
func TestRemoteSrcSharedVectors(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "image-remote-src.json"))
	if err != nil {
		t.Fatal(err)
	}
	var vectors struct {
		Taken, Refused []string
		Patterns       []struct {
			Pattern remotePattern
			Cases   map[string]bool
		}
	}
	if err := json.Unmarshal(raw, &vectors); err != nil {
		t.Fatal(err)
	}
	if len(vectors.Taken) < 10 || len(vectors.Refused) < 40 || len(vectors.Patterns) < 3 {
		t.Fatalf("the vectors were not read: %d %d %d", len(vectors.Taken), len(vectors.Refused), len(vectors.Patterns))
	}
	for _, src := range vectors.Taken {
		if u, err := parseRemoteSrc(src); err != nil || u.String() != src {
			t.Errorf("%q is refused, or read back as %q", src, u.String())
		}
	}
	for _, src := range vectors.Refused {
		if _, err := parseRemoteSrc(src); err == nil {
			t.Errorf("%q is taken", src)
		}
	}
	for _, p := range vectors.Patterns {
		for src, want := range p.Cases {
			u, err := parseRemoteSrc(src)
			if err != nil {
				t.Errorf("%q: %v", src, err)
				continue
			}
			if got := p.Pattern.matches(u); got != want {
				t.Errorf("%+v, %s: allowed %v, want %v", p.Pattern, src, got, want)
			}
		}
	}
}

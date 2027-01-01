package borgo

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"image"
	"image/jpeg"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// The pictures of other sites, against somebody who means harm with them:
// what a flood of addresses costs, what a failure says of the address, how
// long a picture outlives its site, and which bytes are decoded at all. Every
// other site is a listener of the tests' own on 127.0.0.1.

// getImageFrom asks as the visitor at addr
func getImageFrom(ri http.Handler, addr, query string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("GET", "/_image?"+query, nil)
	req.RemoteAddr = addr
	rec := httptest.NewRecorder()
	ri.ServeHTTP(rec, req)
	return rec
}

// held is a site that answers nothing until the test lets it
type heldSite struct {
	inFlight, peak atomic.Int32
	release        chan struct{}
	once           sync.Once
}

func (h *heldSite) open() { h.once.Do(func() { close(h.release) }) }

func (h *heldSite) enter() {
	n := h.inFlight.Add(1)
	for {
		p := h.peak.Load()
		if n <= p || h.peak.CompareAndSwap(p, n) {
			return
		}
	}
}

func newHeldSite(t *testing.T) *heldSite {
	h := &heldSite{release: make(chan struct{})}
	return h
}

// the time one fetch may take is the time from the moment it was asked for:
// standing in line is inside it, not before it
func TestRemoteWaitIsInsideTheTimeOfAFetch(t *testing.T) {
	h := newHeldSite(t)
	pattern, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.enter()
		defer h.inFlight.Add(-1)
		select {
		case <-h.release:
		case <-r.Context().Done():
		}
	}))
	t.Cleanup(h.open)
	f := newRemoteFixture(t, pattern)
	f.ri.remote.settings.Timeout = 1
	f.point("media.test", true, "127.0.0.1")
	base := "http://media.test:" + strconv.Itoa(pattern.Port)
	const asked = remoteHostFetches + remoteHostQueue
	began := time.Now()
	var wg sync.WaitGroup
	codes := make([]int, asked)
	for i := range asked {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes[i] = getImageFrom(f.ri, "198.51.100."+strconv.Itoa(i+1)+":4000", remoteQuery(base+"/"+strconv.Itoa(i)+".jpg", 64)).Code
		}()
	}
	wg.Wait()
	if took := time.Since(began); took > 2500*time.Millisecond {
		t.Fatalf("with a second for a fetch, the last of %d was answered after %v: the line was waited in before the time began", asked, took)
	}
	for i, code := range codes {
		if code != http.StatusGatewayTimeout && code != http.StatusServiceUnavailable {
			t.Errorf("%d: %d", i, code)
		}
	}
}

// a list with a wildcard is as many hosts as somebody cares to name: what
// waits for a fetch is bounded in all, not per host alone
func TestRemoteWaitingIsBoundedInAll(t *testing.T) {
	h := newHeldSite(t)
	site, _ := remoteSite(t, "x.media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.enter()
		defer h.inFlight.Add(-1)
		select {
		case <-h.release:
		case <-r.Context().Done():
		}
	}))
	t.Cleanup(h.open)
	f := newRemoteFixture(t, remotePattern{Protocol: "http", Hostname: "*.media.test", Port: site.Port, Pathname: "/"})
	const asked = remoteFetches + remoteWaiting + 60
	for i := range asked {
		f.point("h"+strconv.Itoa(i)+".media.test", true, "127.0.0.1")
	}
	codes := make(chan int, asked)
	var wg sync.WaitGroup
	for i := range asked {
		wg.Add(1)
		go func() {
			defer wg.Done()
			src := "http://h" + strconv.Itoa(i) + ".media.test:" + strconv.Itoa(site.Port) + "/a.jpg"
			codes <- getImageFrom(f.ri, "198.51.100."+strconv.Itoa(i%250+1)+":4000", remoteQuery(src, 64)).Code
		}()
	}
	busy := 0
	deadline := time.After(30 * time.Second)
	for busy < 60 {
		select {
		case code := <-codes:
			if code != http.StatusServiceUnavailable {
				t.Fatalf("answered %d while every fetch is held", code)
			}
			busy++
		case <-deadline:
			t.Fatalf("%d of 60 past the bound were told to come back; the rest stand in a line with no end", busy)
		}
	}
	if p := h.peak.Load(); p > remoteFetches {
		t.Errorf("%d fetches at once, over the %d allowed", p, remoteFetches)
	}
	f.ri.remote.mu.Lock()
	gates, flights := len(f.ri.remote.gates), len(f.ri.remote.flights)
	f.ri.remote.mu.Unlock()
	if gates > maxRemoteHosts || flights > remoteFetches+remoteWaiting {
		t.Errorf("%d hosts remembered of %d at most, and %d fetches for %d that run or wait", gates, maxRemoteHosts, flights, remoteFetches+remoteWaiting)
	}
	h.open()
	wg.Wait()
}

// what is remembered of hosts has a bound whatever is asked
func TestRemoteHostsRememberedAreBounded(t *testing.T) {
	site, _ := remoteSite(t, "x.media.test", http.NotFoundHandler())
	f := newRemoteFixture(t, remotePattern{Protocol: "http", Hostname: "*.media.test", Port: site.Port, Pathname: "/"})
	f.ri.remote.perClient.most, f.ri.remote.missesPerClient.most = 0, 0
	for i := range maxRemoteHosts + 80 {
		host := "h" + strconv.Itoa(i) + ".media.test"
		f.point(host, true, "127.0.0.1")
		getImage(f.ri, remoteQuery("http://"+host+":"+strconv.Itoa(site.Port)+"/a.jpg", 64))
	}
	f.ri.remote.mu.Lock()
	defer f.ri.remote.mu.Unlock()
	if n := len(f.ri.remote.gates); n > maxRemoteHosts {
		t.Fatalf("%d hosts remembered, over %d", n, maxRemoteHosts)
	}
	if n := len(f.ri.remote.failures); n > maxRemoteFailures {
		t.Fatalf("%d failures remembered, over %d", n, maxRemoteFailures)
	}
}

// a picture that is had is answered from what is had: it never stands in the
// line of the fetches, whoever fills it
func TestRemotePictureThatIsHadNeverWaitsBehindFetches(t *testing.T) {
	var hold atomic.Bool
	h := newHeldSite(t)
	picture := jpegOf(t, photo(80, 60, 255))
	pattern, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if hold.Load() {
			h.enter()
			defer h.inFlight.Add(-1)
			select {
			case <-h.release:
			case <-r.Context().Done():
			}
			return
		}
		w.Write(picture)
	}))
	t.Cleanup(h.open)
	f := newRemoteFixture(t, pattern)
	f.point("media.test", true, "127.0.0.1")
	var mu sync.Mutex
	now := time.Now()
	f.ri.remote.now = func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	base := "http://media.test:" + strconv.Itoa(pattern.Port)
	for _, name := range []string{"/a.jpg", "/b.jpg"} {
		if rec := getImage(f.ri, remoteQuery(base+name, 64)); rec.Code != 200 {
			t.Fatal(rec.Code)
		}
	}
	hold.Store(true)
	// somebody asks for pictures that are not there: the host's fetches are
	// all taken and half its line stands behind them
	const flood = remoteHostFetches + remoteHostQueue/2
	var wg sync.WaitGroup
	for i := range flood {
		wg.Add(1)
		go func() {
			defer wg.Done()
			getImageFrom(f.ri, "198.51.100."+strconv.Itoa(i+1)+":4000", remoteQuery(base+"/nothing-"+strconv.Itoa(i)+".jpg", 64))
		}()
	}
	for wait := time.Now(); h.inFlight.Load() < remoteHostFetches; {
		if time.Since(wait) > 30*time.Second {
			t.Fatal("the flood did not reach the site")
		}
		time.Sleep(5 * time.Millisecond)
	}
	// a picture still believed
	began := time.Now()
	if rec := getImage(f.ri, remoteQuery(base+"/a.jpg", 128)); rec.Code != 200 {
		t.Fatalf("a picture that is had, while the host is flooded: %d", rec.Code)
	}
	// and one past its revalidate, which would be asked about again
	mu.Lock()
	now = now.Add(2 * time.Hour)
	mu.Unlock()
	if rec := getImage(f.ri, remoteQuery(base+"/b.jpg", 128)); rec.Code != 200 {
		t.Fatalf("a picture that is had and due to be asked about, while the host is flooded: %d", rec.Code)
	}
	// (the fetches are held until the end, and give up after longer than this)
	if took := time.Since(began); took > 5*time.Second {
		t.Fatalf("pictures that are had waited %v behind the fetches of pictures that are not there", took)
	}
	h.open()
	wg.Wait()
}

// addresses of one host that lead nowhere, asked from everywhere: past a
// budget the host's new addresses go one at a time, and its pictures that are
// had are still asked about
func TestRemoteMissesOfOneHostAreBudgeted(t *testing.T) {
	var hold atomic.Bool
	h := newHeldSite(t)
	picture := jpegOf(t, photo(80, 60, 255))
	pattern, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/real") {
			w.Write(picture)
			return
		}
		if hold.Load() {
			h.enter()
			defer h.inFlight.Add(-1)
			select {
			case <-h.release:
			case <-r.Context().Done():
			}
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(h.open)
	f := newRemoteFixture(t, pattern)
	f.point("media.test", true, "127.0.0.1")
	var mu sync.Mutex
	now := time.Now()
	f.ri.remote.now = func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	base := "http://media.test:" + strconv.Itoa(pattern.Port)
	if rec := getImage(f.ri, remoteQuery(base+"/real-1.jpg", 64)); rec.Code != 200 {
		t.Fatal(rec.Code)
	}
	// each from another visitor: no one of them is over a limit of their own
	for i := range remoteHostMisses {
		if rec := getImageFrom(f.ri, "198.51.100."+strconv.Itoa(i+1)+":4000", remoteQuery(base+"/nothing-"+strconv.Itoa(i)+".jpg", 64)); rec.Code != http.StatusNotFound {
			t.Fatalf("%d: %d", i, rec.Code)
		}
	}
	hold.Store(true)
	const more = 12
	codes := make(chan int, more)
	var wg sync.WaitGroup
	for i := range more {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes <- getImageFrom(f.ri, "203.0.113."+strconv.Itoa(i+1)+":4000", remoteQuery(base+"/nothing-more-"+strconv.Itoa(i)+".jpg", 64)).Code
		}()
	}
	busy := 0
	deadline := time.After(30 * time.Second)
	for busy < more-1 {
		select {
		case code := <-codes:
			if code != http.StatusServiceUnavailable {
				t.Fatalf("answered %d", code)
			}
			busy++
		case <-deadline:
			t.Fatalf("a host over its budget of misses: %d of %d new addresses were told to come back, %d reached the site at once", busy, more-1, h.peak.Load())
		}
	}
	if p := h.peak.Load(); p > 1 {
		t.Fatalf("%d new addresses of a host over its budget were fetched at once", p)
	}
	// the host's own pictures are still asked about, and still new ones made of them
	mu.Lock()
	now = now.Add(2 * time.Second)
	mu.Unlock()
	f.ri.remote.mu.Lock()
	f.ri.remote.records[base+"/real-1.jpg"].fresh = time.Time{}
	f.ri.remote.mu.Unlock()
	if rec := getImage(f.ri, remoteQuery(base+"/real-1.jpg", 128)); rec.Code != 200 {
		t.Fatalf("a picture of the host that is had: %d", rec.Code)
	}
	h.open()
	wg.Wait()
	// the budget is of a while, not for good
	hold.Store(false)
	mu.Lock()
	now = now.Add(remoteMissWindow + time.Second)
	mu.Unlock()
	if rec := getImageFrom(f.ri, "203.0.113.200:4000", remoteQuery(base+"/real-2.jpg", 64)); rec.Code != 200 {
		t.Fatalf("after the while: %d", rec.Code)
	}
}

// one visitor asks for more new pictures than a page has: the fetches made on
// their word have a number, and the misses a smaller one; what is had is
// theirs as it is anybody's
func TestRemoteFetchesOnOneVisitorsWordAreLimited(t *testing.T) {
	var hits atomic.Int32
	picture := jpegOf(t, photo(40, 30, 255))
	pattern, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if strings.HasPrefix(r.URL.Path, "/nothing") {
			http.NotFound(w, r)
			return
		}
		w.Write(picture)
	}))
	f := newRemoteFixture(t, pattern)
	f.point("media.test", true, "127.0.0.1")
	f.ri.remote.perClient.most = 12
	f.ri.remote.missesPerClient.most = 5
	base := "http://media.test:" + strconv.Itoa(pattern.Port)
	const greedy, other = "198.51.100.7:4000", "198.51.100.8:4000"
	for i := range 12 {
		if rec := getImageFrom(f.ri, greedy, remoteQuery(base+"/"+strconv.Itoa(i)+".jpg", 64)); rec.Code != 200 {
			t.Fatalf("%d: %d", i, rec.Code)
		}
	}
	before := hits.Load()
	rec := getImageFrom(f.ri, greedy, remoteQuery(base+"/one-more.jpg", 64))
	if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("the thirteenth new picture on one visitor's word: %d, Retry-After %q", rec.Code, rec.Header().Get("Retry-After"))
	}
	if hits.Load() != before {
		t.Fatal("a fetch was made for a visitor over the limit")
	}
	// what is had is answered to them all the same, at any size
	if rec := getImageFrom(f.ri, greedy, remoteQuery(base+"/3.jpg", 128)); rec.Code != 200 {
		t.Fatalf("a picture that is had, for a visitor over the limit: %d", rec.Code)
	}
	// and another visitor is not the first one
	if rec := getImageFrom(f.ri, other, remoteQuery(base+"/one-more.jpg", 64)); rec.Code != 200 {
		t.Fatalf("another visitor: %d", rec.Code)
	}
	// misses have a smaller number
	const prober = "198.51.100.9:4000"
	for i := range 5 {
		if rec := getImageFrom(f.ri, prober, remoteQuery(base+"/nothing-"+strconv.Itoa(i)+".jpg", 64)); rec.Code != http.StatusNotFound {
			t.Fatalf("%d: %d", i, rec.Code)
		}
	}
	if rec := getImageFrom(f.ri, prober, remoteQuery(base+"/real.jpg", 64)); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("a visitor whose last five addresses led nowhere: %d", rec.Code)
	}
	// the limit is not remembered as the picture's own failure
	if rec := getImageFrom(f.ri, other, remoteQuery(base+"/real.jpg", 64)); rec.Code != 200 {
		t.Fatalf("the picture a limited visitor asked for, asked by another: %d", rec.Code)
	}
}

// an address may carry a signature in its query: no failure says it, to the
// log, to the visitor, in a header or on /metrics
func TestRemoteFailuresNeverNameTheQuery(t *testing.T) {
	const secret = "SECRETSIGNATURE"
	picture := jpegOf(t, photo(80, 60, 255))
	var elsewherePort int
	site, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/slow.jpg":
			select {
			case <-time.After(3 * time.Second):
			case <-r.Context().Done():
			}
		case "/away.jpg":
			http.Redirect(w, r, "http://elsewhere.test:"+strconv.Itoa(elsewherePort)+"/a.jpg?token="+secret+"2", http.StatusFound)
		case "/loop.jpg":
			http.Redirect(w, r, "/loop.jpg?token="+secret+"&n="+strconv.Itoa(len(r.URL.RawQuery)), http.StatusFound)
		case "/500.jpg":
			http.Error(w, "no", http.StatusInternalServerError)
		case "/403.jpg":
			http.Error(w, "no", http.StatusForbidden)
		case "/html.jpg":
			w.Write([]byte("<html>" + r.URL.RawQuery))
		case "/big.jpg":
			w.Write(make([]byte, 3<<20))
		case "/cut.jpg":
			w.Header().Set("Content-Length", "100000")
			w.Write(picture[:100])
			if hj, ok := w.(http.Hijacker); ok {
				c, _, _ := hj.Hijack()
				c.Close()
			}
		case "/encoded.jpg":
			w.Header().Set("Content-Encoding", "br")
			w.Write(picture)
		default:
			http.NotFound(w, r)
		}
	}))
	elsewhere, _ := remoteSite(t, "elsewhere.test", servePicture(picture))
	elsewherePort = elsewhere.Port
	// a port nothing listens on
	closed, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	closedPort := closed.Addr().(*net.TCPAddr).Port
	closed.Close()
	// a listener that speaks no TLS, asked over https
	plain := httptest.NewServer(servePicture(picture))
	t.Cleanup(plain.Close)
	plainURL, _ := url.Parse(plain.URL)
	plainPort, _ := strconv.Atoi(plainURL.Port())
	// and one whose certificate nobody vouches for
	secure := httptest.NewTLSServer(servePicture(picture))
	t.Cleanup(secure.Close)
	secureURL, _ := url.Parse(secure.URL)
	securePort, _ := strconv.Atoi(secureURL.Port())

	site.Query = true
	f := newRemoteFixture(t, site,
		remotePattern{Protocol: "http", Hostname: "closed.test", Port: closedPort, Pathname: "/", Query: true},
		remotePattern{Protocol: "https", Hostname: "plain.test", Port: plainPort, Pathname: "/", Query: true},
		remotePattern{Protocol: "https", Hostname: "example.com", Port: securePort, Pathname: "/", Query: true},
		remotePattern{Protocol: "https", Hostname: "inside.test", Pathname: "/", Query: true},
		remotePattern{Protocol: "https", Hostname: "nowhere.test", Pathname: "/", Query: true},
	)
	f.ri.remote.settings.Timeout = 1
	f.ri.remote.perClient.most, f.ri.remote.missesPerClient.most = 0, 0
	for _, host := range []string{"media.test", "closed.test", "plain.test", "example.com"} {
		f.point(host, true, "127.0.0.1")
	}
	f.point("inside.test", false, "10.0.0.7")
	base := "http://media.test:" + strconv.Itoa(site.Port)
	q := "?token=" + secret + "&expires=99"
	cases := map[string]string{
		"nothing listens":           "http://closed.test:" + strconv.Itoa(closedPort) + "/a.jpg" + q,
		"no tls":                    "https://plain.test:" + strconv.Itoa(plainPort) + "/a.jpg" + q,
		"a certificate of nobody's": "https://example.com:" + strconv.Itoa(securePort) + "/a.jpg" + q,
		"resolves inside":           "https://inside.test/a.jpg" + q,
		"resolves nowhere":          "https://nowhere.test/a.jpg" + q,
		"too slow":                  base + "/slow.jpg" + q,
		"redirected off the list":   base + "/away.jpg" + q,
		"redirected in a ring":      base + "/loop.jpg" + q,
		"500":                       base + "/500.jpg" + q,
		"403":                       base + "/403.jpg" + q,
		"404":                       base + "/gone.jpg" + q,
		"not a picture":             base + "/html.jpg" + q,
		"too large":                 base + "/big.jpg" + q,
		"cut short":                 base + "/cut.jpg" + q,
		"in another coding":         base + "/encoded.jpg" + q,
	}
	for name, src := range cases {
		var rec *httptest.ResponseRecorder
		logged := captureLog(t, func() { rec = getImage(f.ri, remoteQuery(src, 64)) })
		if rec.Code == 200 {
			t.Errorf("%s: answered 200", name)
			continue
		}
		if logged == "" {
			t.Errorf("%s: nothing was logged", name)
		}
		said := logged + "\n" + rec.Body.String()
		for k, v := range rec.Header() {
			said += "\n" + k + ": " + strings.Join(v, ",")
		}
		for _, never := range []string{secret, "token=", "expires="} {
			if strings.Contains(said, never) {
				t.Errorf("%s: the query is named (%q):\n%s", name, never, said)
			}
		}
	}
	var b strings.Builder
	renderRemoteImageMetrics(&b)
	if strings.Contains(b.String(), secret) || strings.Contains(b.String(), "media.test") {
		t.Errorf("/metrics names an address:\n%s", b.String())
	}
}

// a picture outlives its site while the site is down, and for so long: it
// does not outlive the site's saying no
func TestRemoteStaleIsForASiteThatIsDownAndForAWhile(t *testing.T) {
	picture := jpegOf(t, photo(80, 60, 255))
	for _, c := range []struct {
		status int
		kept   bool
	}{
		{http.StatusUnauthorized, false}, {http.StatusForbidden, false}, {http.StatusNotFound, false}, {http.StatusGone, false}, {http.StatusUnavailableForLegalReasons, false},
		{http.StatusBadRequest, false},
		{http.StatusInternalServerError, true}, {http.StatusBadGateway, true}, {http.StatusServiceUnavailable, true}, {http.StatusGatewayTimeout, true}, {http.StatusTooManyRequests, true},
		// 0: the connection is closed without an answer
		{0, true},
	} {
		t.Run(strconv.Itoa(c.status), func(t *testing.T) {
			var down atomic.Bool
			pattern, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if !down.Load() {
					w.Write(picture)
					return
				}
				if c.status == 0 {
					if hj, ok := w.(http.Hijacker); ok {
						conn, _, _ := hj.Hijack()
						conn.Close()
					}
					return
				}
				http.Error(w, "no", c.status)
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
			rec := getImage(f.ri, remoteQuery(src, 64))
			if c.kept && rec.Code != 200 {
				t.Fatalf("the site is down (%d) and the picture went with it: %d", c.status, rec.Code)
			}
			if !c.kept && rec.Code == 200 {
				t.Fatalf("the site says %d and the picture is still shown", c.status)
			}
			if !c.kept {
				// not at another size either, from the copy on the disk
				if rec := getImage(f.ri, remoteQuery(src, 128)); rec.Code == 200 {
					t.Fatalf("the site says %d and the picture is still made at a new size", c.status)
				}
				return
			}
			// kept, asked about again and again, and not for ever
			for range 30 {
				now = now.Add(remoteStaleFor + time.Second)
				if time.Until(now) > 2*time.Hour+remoteStaleMax {
					break
				}
			}
			now = time.Now().Add(2*time.Hour + remoteStaleMax + time.Hour)
			if rec := getImage(f.ri, remoteQuery(src, 64)); rec.Code == 200 {
				t.Fatalf("%v after the site last vouched for it, the picture is still shown", time.Until(now).Round(time.Hour))
			}
		})
	}
}

// a stale picture is renewed by each failure only up to the end: asked every
// minute of a day and a half, it stops being shown
func TestRemoteStaleIsNotRenewedForEver(t *testing.T) {
	picture := jpegOf(t, photo(80, 60, 255))
	var down atomic.Bool
	pattern, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if down.Load() {
			http.Error(w, "down", http.StatusServiceUnavailable)
			return
		}
		w.Write(picture)
	}))
	f := newRemoteFixture(t, pattern)
	f.point("media.test", true, "127.0.0.1")
	start := time.Now()
	now := start
	f.ri.remote.now = func() time.Time { return now }
	src := "http://media.test:" + strconv.Itoa(pattern.Port) + "/a.jpg"
	if rec := getImage(f.ri, remoteQuery(src, 64)); rec.Code != 200 {
		t.Fatal(rec.Code)
	}
	down.Store(true)
	lost := time.Duration(0)
	for step := 0; step < 4000; step++ {
		now = now.Add(remoteStaleFor + time.Second)
		if rec := getImage(f.ri, remoteQuery(src, 64)); rec.Code != 200 {
			lost = now.Sub(start)
			break
		}
	}
	end := time.Duration(f.ri.remote.settings.Revalidate)*time.Second + remoteStaleMax
	if lost == 0 || lost > end+5*time.Minute {
		t.Fatalf("a picture whose site has been down since was still shown after %v (lost at %v)", end, lost)
	}
	if lost < end-5*time.Minute {
		t.Fatalf("lost at %v, before the %v it is kept", lost, end)
	}
}

// scanBomb is a progressive jpeg of 1208 x 1736 whose every scan is thirteen
// bytes: a refinement of coefficients that are all zero, said to run to the
// end of the picture. Each is 32767 blocks for the decoder to go through
func scanBomb(scans int) []byte {
	var b bytes.Buffer
	b.Write([]byte{0xff, 0xd8})
	b.Write([]byte{0xff, 0xdb, 0x00, 0x43, 0x00})
	b.Write(bytes.Repeat([]byte{1}, 64))
	b.Write([]byte{0xff, 0xc2, 0x00, 0x0b, 0x08})
	binary.Write(&b, binary.BigEndian, uint16(1736))
	binary.Write(&b, binary.BigEndian, uint16(1208))
	b.Write([]byte{0x01, 0x01, 0x11, 0x00})
	// two huffman tables of one code each, one bit long: dc 0 -> 0, ac 0 -> 0xe0, a run of blocks
	for _, table := range [][2]byte{{0x00, 0x00}, {0x10, 0xe0}} {
		b.Write([]byte{0xff, 0xc4, 0x00, 0x14, table[0], 1})
		b.Write(make([]byte, 15))
		b.WriteByte(table[1])
	}
	for range scans {
		// one component, coefficients 1 to 63, a refinement of bit 0
		b.Write([]byte{0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x01, 0x3f, 0x10})
		// the code, fourteen bits of ones: 32767 blocks with nothing in them
		b.Write([]byte{0x7f, 0xff, 0x00})
	}
	b.Write([]byte{0xff, 0xd9})
	return b.Bytes()
}

// a few kilobytes of jpeg can ask a decoder for minutes: Go's goes through
// every block of every scan, and has no number of scans it stops at. The
// header says how many there are, and a picture past the number is not decoded
func TestJPEGOfManyScansIsRefusedBeforeItIsDecoded(t *testing.T) {
	timeOf := func(scans int) (time.Duration, error) {
		data := scanBomb(scans)
		began := time.Now()
		_, err := jpeg.Decode(bytes.NewReader(data))
		return time.Since(began), err
	}
	few, err := timeOf(2)
	if err != nil {
		t.Fatalf("the test's own jpeg is not one the decoder reads: %v", err)
	}
	many, err := timeOf(402)
	if err != nil {
		t.Fatal(err)
	}
	perScan := (many - few) / 400
	bomb := scanBomb(402)
	t.Logf("go's decoder: %v for 2 scans, %v for 402 (%d bytes): %v a scan of 13 bytes, which is %v for a megabyte of them", few, many, len(bomb), perScan, perScan*time.Duration((1<<20)/13))
	if perScan < 20*time.Microsecond {
		t.Fatalf("the decoder no longer pays for a scan (%v): this test proves nothing now", perScan)
	}
	if _, _, err := inspectPicture(bomb, 4_000_000, maxImageSide); !errors.Is(err, errNotPicture) {
		t.Fatalf("a jpeg of 402 scans is taken for a picture to decode: %v", err)
	}
	// a progressive jpeg as an encoder writes one has ten or so
	if _, _, err := inspectPicture(scanBomb(maxJPEGScans), 4_000_000, maxImageSide); err != nil {
		t.Fatalf("a jpeg of %d scans: %v", maxJPEGScans, err)
	}
	if _, _, err := inspectPicture(scanBomb(maxJPEGScans+1), 4_000_000, maxImageSide); !errors.Is(err, errNotPicture) {
		t.Fatalf("a jpeg of %d scans: %v", maxJPEGScans+1, err)
	}
	// and an ordinary one is as it was
	if _, _, err := inspectPicture(jpegOf(t, photo(80, 60, 255)), 4_000_000, maxImageSide); err != nil {
		t.Fatal(err)
	}
	// the bytes of a scan that look like a marker are not one: ff 00 and the restarts
	if n := jpegScans([]byte{0xff, 0xd8, 0xff, 0xda, 0x00, 0x02, 0xff, 0x00, 0xff, 0xd0, 0x12, 0xff, 0xda, 0x00, 0x02, 0x00, 0xff, 0xd9}, 100); n != 2 {
		t.Fatalf("%d scans counted of 2", n)
	}
	// from the other site, it is no picture
	pattern, _ := remoteSite(t, "media.test", servePicture(bomb))
	f := newRemoteFixture(t, pattern)
	f.point("media.test", true, "127.0.0.1")
	// decoded, each of them takes the time of its scans: the quickest of three
	// addresses is the work, and a slower one is the machine's
	quickest := time.Hour
	for _, name := range []string{"/a.jpg", "/b.jpg", "/c.jpg"} {
		began := time.Now()
		if rec := getImage(f.ri, remoteQuery("http://media.test:"+strconv.Itoa(pattern.Port)+name, 64)); rec.Code != http.StatusUnsupportedMediaType {
			t.Fatalf("%s: %d", name, rec.Code)
		}
		quickest = min(quickest, time.Since(began))
	}
	if quickest > many/2+500*time.Millisecond {
		t.Fatalf("refused after %v", quickest)
	}
}

func TestRemoteAddressesOfTheReviewAreNeverFetchedFrom(t *testing.T) {
	for _, a := range []string{
		"168.63.129.16",   // the wire server of a cloud
		"::7f00:1",        // ::127.0.0.1, an ipv4 address written as an ipv6 one
		"::a9fe:a9fe",     // ::169.254.169.254
		"::5db8:d822",     // any ipv4-compatible address at all
		"::ffff:0:7f00:1", // ipv4-translated
		"::ffff:0:a9fe:a9fe",
		"5f00::1", // segment routing
		"3fff::1", // documentation
		"3fff:fff::1",
		"::ffff:168.63.129.16",
	} {
		if remoteAddrAllowed(netip.MustParseAddr(a)) {
			t.Errorf("%s is fetched from", a)
		}
	}
	for _, a := range []string{"168.63.129.17", "5f01::1", "3ffe::1", "2606:4700:4700::1111"} {
		if !remoteAddrAllowed(netip.MustParseAddr(a)) {
			t.Errorf("%s, a public address, is refused", a)
		}
	}
}

// a name that leads back to this machine by its public address is this machine
func TestRemoteOwnAddressesAreNeverFetchedFrom(t *testing.T) {
	var hits atomic.Int32
	pattern, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits.Add(1) }))
	settings := testImageSettings()
	settings.Remote = &imageRemoteSettings{Patterns: []remotePattern{pattern, {Protocol: "https", Hostname: "93.184.216.34", Pathname: "/"}}, MaxBytes: 1 << 20, Timeout: 2, Revalidate: 60}
	ri, _ := newTestImages(t, settings, nil, ImageAccess{})
	ri.remote.lookup = func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
	}
	ri.remote.ownAddrs = func() []netip.Addr {
		return []netip.Addr{netip.MustParseAddr("10.1.2.3"), netip.MustParseAddr("93.184.216.34"), netip.MustParseAddr("2606:4700::99")}
	}
	if ri.remote.addrAllowed("media.test", netip.MustParseAddr("93.184.216.34")) || ri.remote.addrAllowed("media.test", netip.MustParseAddr("::ffff:93.184.216.34")) || ri.remote.addrAllowed("x.test", netip.MustParseAddr("2606:4700::99")) {
		t.Fatal("an address of this machine's own interfaces is fetched from")
	}
	if !ri.remote.addrAllowed("media.test", netip.MustParseAddr("93.184.216.35")) {
		t.Fatal("a public address that is not this machine's is refused")
	}
	for _, src := range []string{"http://media.test:" + strconv.Itoa(pattern.Port) + "/a.jpg", "https://93.184.216.34/a.jpg"} {
		if rec := getImage(ri, remoteQuery(src, 64)); rec.Code != http.StatusBadGateway {
			t.Fatalf("%s: %d", src, rec.Code)
		}
	}
	if hits.Load() != 0 {
		t.Fatal("a connection was made")
	}
	// the machine's real interfaces are read, and loopback is among what is refused anyway
	real := newRemoteImages(*settings.Remote, 1, nil)
	for _, a := range real.ownAddrs() {
		if real.addrAllowed("media.test", a) {
			t.Errorf("%s, an address of this machine, is fetched from", a)
		}
	}
}

// the port is the pattern's: one that names none is the scheme's own and no other
func TestRemotePortIsTheOneThePatternNames(t *testing.T) {
	var otherPort int
	picture := jpegOf(t, photo(80, 60, 255))
	var otherHits atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		otherHits.Add(1)
		w.Write(picture)
	}))
	t.Cleanup(other.Close)
	ou, _ := url.Parse(other.URL)
	otherPort, _ = strconv.Atoi(ou.Port())
	site, _ := remoteSite(t, "media.test", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://media.test:"+strconv.Itoa(otherPort)+"/a.jpg", http.StatusFound)
	}))
	f := newRemoteFixture(t, site, remotePattern{Protocol: "https", Hostname: "secure.test", Pathname: "/"}, remotePattern{Protocol: "http", Hostname: "plain.test", Pathname: "/"})
	f.point("media.test", true, "127.0.0.1")
	for _, src := range []string{
		"https://secure.test:8443/a.jpg", "https://secure.test:22/a.jpg", "https://secure.test:6379/a.jpg", "http://secure.test/a.jpg",
		"http://plain.test:8080/a.jpg", "http://plain.test:25/a.jpg",
		"http://media.test:" + strconv.Itoa(otherPort) + "/a.jpg",
	} {
		if rec := getImage(f.ri, remoteQuery(src, 64)); rec.Code != http.StatusBadRequest {
			t.Errorf("%s, a port the list does not name: %d", src, rec.Code)
		}
	}
	// and a redirect to another port of a listed host is to an address off the list
	if rec := getImage(f.ri, remoteQuery("http://media.test:"+strconv.Itoa(site.Port)+"/a.jpg", 64)); rec.Code != http.StatusBadGateway {
		t.Fatalf("redirected to another port: %d", rec.Code)
	}
	if otherHits.Load() != 0 {
		t.Fatal("a port the list does not name was connected to")
	}
	for _, p := range []remotePattern{{Protocol: "https", Hostname: "secure.test", Pathname: "/"}} {
		for src, want := range map[string]bool{"https://secure.test/a.jpg": true, "https://secure.test:444/a.jpg": false} {
			u, err := parseRemoteSrc(src)
			if err != nil || p.matches(u) != want {
				t.Errorf("%s: %v", src, err)
			}
		}
	}
}

func TestRemotePathHasNoSecondReading(t *testing.T) {
	for _, src := range []string{
		"https://media.example.com/a/..;/b.jpg",
		"https://media.example.com/..;x=1/a.jpg",
		"https://media.example.com/.;/a.jpg",
		"https://media.example.com/a/.;v=2/b.jpg",
		"https://media.example.com/a/..;",
		"https://media.example.com/a%25b.jpg",
		"https://media.example.com/a%252Fb.jpg",
		"https://media.example.com/%252E%252E/a.jpg",
		"https://media.example.com/a.jpg?x=%252F",
		"https://media.example.com/a%2Fb.jpg",
		"https://media.example.com/a%2fb.jpg",
		"https://media.example.com/a%5Cb.jpg",
		"https://media.example.com/a%2Eb.jpg",
	} {
		if u, err := parseRemoteSrc(src); err == nil {
			t.Errorf("%s is taken, as %s", src, u)
		}
	}
	for _, src := range []string{"https://media.example.com/a;v=2/b.jpg", "https://media.example.com/a..b;/c.jpg", "https://media.example.com/...;/c.jpg", "https://media.example.com/a%20b.jpg"} {
		if _, err := parseRemoteSrc(src); err != nil {
			t.Errorf("%s is refused", src)
		}
	}
	if (&imageRemoteSettings{Patterns: []remotePattern{{Protocol: "https", Hostname: "media.example.com", Pathname: "/a/..;/"}}, MaxBytes: 1 << 20, Timeout: 5}).check("images.json") == nil {
		t.Error("a pattern with a ..; segment is taken")
	}
}

// a decoder that is not borgo's own and does not say it runs shut in is
// handed nothing another site sent: not the header, not the picture
func TestRemoteBytesReachOnlyADecoderThatIsShutIn(t *testing.T) {
	avif := append([]byte{0, 0, 0, 0x1c, 'f', 't', 'y', 'p', 'a', 'v', 'i', 'f'}, make([]byte, 64)...)
	var configs, decodes atomic.Int32
	register := func(sandboxed bool) {
		codecsMu.Lock()
		imageDecoders["avif"] = ImageDecoder{
			Config: func(io.Reader) (image.Config, error) {
				configs.Add(1)
				return image.Config{Width: 80, Height: 60}, nil
			},
			Decode: func(io.Reader) (image.Image, error) {
				decodes.Add(1)
				return photo(80, 60, 255), nil
			},
			Magic:     func(h []byte) bool { return len(h) >= 12 && string(h[4:12]) == "ftypavif" },
			Sandboxed: sandboxed,
		}
		codecsMu.Unlock()
	}
	codecsMu.Lock()
	before, had := imageDecoders["avif"]
	codecsMu.Unlock()
	t.Cleanup(func() {
		codecsMu.Lock()
		if had {
			imageDecoders["avif"] = before
		} else {
			delete(imageDecoders, "avif")
		}
		codecsMu.Unlock()
	})
	pattern, _ := remoteSite(t, "media.test", servePicture(avif))
	src := "http://media.test:" + strconv.Itoa(pattern.Port) + "/a.avif"

	register(false)
	f := newRemoteFixture(t, pattern)
	f.point("media.test", true, "127.0.0.1")
	var rec *httptest.ResponseRecorder
	logged := captureLog(t, func() { rec = getImage(f.ri, remoteQuery(src, 64)) })
	if rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("an avif of another site, with a decoder of the host's: %d", rec.Code)
	}
	if configs.Load() != 0 || decodes.Load() != 0 {
		t.Fatalf("the decoder was handed the bytes: %d headers, %d pictures", configs.Load(), decodes.Load())
	}
	if !strings.Contains(logged, "nodynamic") {
		t.Errorf("the log does not say what to do: %s", logged)
	}
	// the app's own file is the app's to decode as it likes
	if _, _, err := inspectPicture(avif, 4_000_000, maxImageSide); err != nil {
		t.Fatalf("a file of the app's own: %v", err)
	}

	register(true)
	f = newRemoteFixture(t, pattern)
	f.point("media.test", true, "127.0.0.1")
	if rec := getImage(f.ri, remoteQuery(src, 64)); rec.Code != 200 {
		t.Fatalf("an avif of another site, with a decoder that is shut in: %d %s", rec.Code, rec.Body.String())
	}
	// the four borgo reads itself are go's own code, and are taken
	codecsMu.RLock()
	defer codecsMu.RUnlock()
	for _, name := range []string{"jpeg", "png", "gif", "webp"} {
		if !imageDecoders[name].Sandboxed {
			t.Errorf("%s is not counted as shut in", name)
		}
	}
}

// this machine is fetched from under borgo dev alone, and "under borgo dev"
// is two facts: what the process is told, and what the build wrote. A
// production build writes no such leave, whatever the process is told
func TestRemoteLoopbackNeedsTheDevBuildAndTheDevProcess(t *testing.T) {
	pattern, srv := remoteSite(t, "127.0.0.1", servePicture(jpegOf(t, photo(80, 60, 255))))
	src := srv.URL + "/a.jpg"
	for _, c := range []struct {
		build, process, taken bool
	}{{false, false, false}, {false, true, false}, {true, false, false}, {true, true, true}} {
		settings := testImageSettings()
		settings.Remote = &imageRemoteSettings{Patterns: []remotePattern{pattern}, MaxBytes: 1 << 20, Timeout: 5, Revalidate: 60, Loopback: c.build}
		ri, _ := newTestImages(t, settings, nil, ImageAccess{})
		ri.remote.setDev(c.process)
		rec := getImage(ri, remoteQuery(src, 64))
		if (rec.Code == 200) != c.taken {
			t.Errorf("a dev build %v, a dev process %v: %d", c.build, c.process, rec.Code)
		}
	}
}

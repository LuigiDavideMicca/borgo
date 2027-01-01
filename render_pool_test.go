package borgo

import (
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func poolOver(t *testing.T, urls ...string) (*renderPool, *http.Client, string) {
	t.Helper()
	all, err := renderURLs(strings.Join(urls, ","))
	if err != nil {
		t.Fatal(err)
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	t.Cleanup(transport.CloseIdleConnections)
	p := newRenderPool(transport, all[0], all[1:]).(*renderPool)
	return p, &http.Client{Transport: p}, urls[0]
}

// an address where nothing listens
func refusedAddr(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return "http://" + l.Addr().String()
}

func TestRenderPoolOfOneIsTheTransport(t *testing.T) {
	u, _ := url.Parse("http://127.0.0.1:1")
	if got := newRenderPool(http.DefaultTransport, u, nil); got != http.DefaultTransport {
		t.Errorf("one render service goes through %T", got)
	}
}

// a page that streams keeps its process busy until its body ends: the next
// ones go to the other, and the count comes back whether the body is read to
// its end or closed before
func TestRenderPoolAsksTheLeastBusy(t *testing.T) {
	var hits [2]atomic.Int64
	hold := make(chan struct{})
	serve := func(n int) *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits[n].Add(1)
			io.WriteString(w, "a")
			if r.URL.Path == "/slow" {
				w.(http.Flusher).Flush()
				<-hold
			}
		}))
	}
	a, b := serve(0), serve(1)
	defer a.Close()
	defer b.Close()
	p, client, base := poolOver(t, a.URL, b.URL)
	slow, err := client.Get(base + "/slow")
	if err != nil {
		t.Fatal(err)
	}
	busy := 0
	if hits[1].Load() == 1 {
		busy = 1
	}
	for range 10 {
		res, err := client.Get(base + "/")
		if err != nil {
			t.Fatal(err)
		}
		io.ReadAll(res.Body)
		res.Body.Close()
	}
	if hits[busy].Load() != 1 || hits[1-busy].Load() != 10 {
		t.Errorf("the busy process was asked: %d and %d", hits[0].Load(), hits[1].Load())
	}
	close(hold)
	slow.Body.Close()
	slow.Body.Close()
	for _, b := range p.backends {
		if n := b.active.Load(); n != 0 {
			t.Errorf("%s still counts %d in flight", b.host, n)
		}
	}
	// idle, they take turns
	before := [2]int64{hits[0].Load(), hits[1].Load()}
	for range 10 {
		res, _ := client.Get(base + "/")
		io.ReadAll(res.Body)
		res.Body.Close()
	}
	if x, y := hits[0].Load()-before[0], hits[1].Load()-before[1]; x != 5 || y != 5 {
		t.Errorf("idle, they were asked %d and %d of 10", x, y)
	}
}

// a process still booting refuses the connection: the page is another's, and
// the one that refused is passed over for a moment
func TestRenderPoolPassesOverOneThatRefuses(t *testing.T) {
	var hits atomic.Int64
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits.Add(1) }))
	defer up.Close()
	p, client, base := poolOver(t, refusedAddr(t), up.URL)
	for range 6 {
		res, err := client.Get(base + "/")
		if err != nil {
			t.Fatalf("a page failed though a process was up: %v", err)
		}
		res.Body.Close()
	}
	if hits.Load() != 6 {
		t.Errorf("%d of 6 reached the one that was up", hits.Load())
	}
	if p.backends[0].restUntil.Load() == 0 {
		t.Error("the one that refused does not rest")
	}
	// it is asked again once its rest is over
	p.now = func() time.Time { return time.Now().Add(time.Minute) }
	if a, b := p.pick(nil), p.pick(nil); a == b {
		t.Error("the one that refused is never asked again")
	}
}

func TestRenderPoolAllDown(t *testing.T) {
	p, client, base := poolOver(t, refusedAddr(t), refusedAddr(t))
	for range 2 {
		if res, err := client.Get(base + "/"); err == nil {
			res.Body.Close()
			t.Fatal("an answer from nobody")
		}
	}
	for _, b := range p.backends {
		if b.active.Load() != 0 {
			t.Error("a refused connection still counts")
		}
	}
}

// a post reached a process that broke: it may have acted, and nobody sends it twice
func TestRenderPoolSendsNothingTwice(t *testing.T) {
	var hits atomic.Int64
	broken := func() *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			panic(http.ErrAbortHandler)
		}))
	}
	a, b := broken(), broken()
	defer a.Close()
	defer b.Close()
	_, client, base := poolOver(t, a.URL, b.URL)
	if res, err := client.Post(base+"/", "text/plain", strings.NewReader("x")); err == nil {
		res.Body.Close()
		t.Fatal("answered")
	}
	if hits.Load() != 1 {
		t.Errorf("sent %d times", hits.Load())
	}
}

// whichever process answers, the host it is asked under is the one name the
// front was given, and the answer's request is the one that was made
func TestRenderPoolKeepsTheName(t *testing.T) {
	var mu sync.Mutex
	hosts := map[string]int{}
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { mu.Lock(); hosts[r.Host]++; mu.Unlock() })
	a, b := httptest.NewServer(h), httptest.NewServer(h)
	defer a.Close()
	defer b.Close()
	_, client, base := poolOver(t, a.URL, b.URL)
	for range 4 {
		res, err := client.Get(base + "/x")
		if err != nil {
			t.Fatal(err)
		}
		if res.Request.URL.String() != base+"/x" {
			t.Errorf("the answer is for %s", res.Request.URL)
		}
		res.Body.Close()
	}
	if len(hosts) != 1 || hosts[strings.TrimPrefix(base, "http://")] != 4 {
		t.Errorf("hosts asked: %v", hosts)
	}
}

func TestRenderProbeAsksEveryProcess(t *testing.T) {
	var keys atomic.Int64
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(internalKeyHeader) == "k" {
			keys.Add(1)
		}
	})
	a, b := httptest.NewServer(h), httptest.NewServer(h)
	defer a.Close()
	ua, _ := url.Parse(a.URL)
	ub, _ := url.Parse(b.URL)
	if got := newRenderProbe(ua, "k", http.DefaultTransport, ub).reachability(); got != "reachable" || keys.Load() != 2 {
		t.Errorf("both up: %q, %d asked", got, keys.Load())
	}
	b.Close()
	if got := newRenderProbe(ua, "k", http.DefaultTransport, ub).reachability(); got != "down" {
		t.Errorf("one down: %q", got)
	}
}

func TestRenderURLs(t *testing.T) {
	got, err := renderURLs("http://127.0.0.1:1, http://127.0.0.1:2")
	if err != nil || len(got) != 2 || got[1].Host != "127.0.0.1:2" {
		t.Errorf("%v %v", got, err)
	}
	for _, bad := range []string{"http://127.0.0.1:1,", "http://127.0.0.1:1,http://127.0.0.1:1", "http://a,b", "http://a/x,http://b"} {
		if _, err := renderURLs(bad); err == nil {
			t.Errorf("%q is accepted", bad)
		}
	}
}

// onceBody cannot be read again once a transport has closed it
type onceBody struct {
	io.Reader
	closed bool
}

func (b *onceBody) Read(p []byte) (int, error) {
	if b.closed {
		return 0, errors.New("read after it was closed")
	}
	return b.Reader.Read(p)
}

func (b *onceBody) Close() error { b.closed = true; return nil }

func TestRenderPoolSendsABodyAgainFromItsStart(t *testing.T) {
	var got string
	there := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		got = string(b)
	}))
	defer there.Close()
	p, _, base := poolOver(t, refusedAddr(t), there.URL)
	body := func() (io.ReadCloser, error) { return &onceBody{Reader: strings.NewReader("whole")}, nil }
	// either may be the first that is asked: within two, the one that is gone was
	for range 2 {
		req, _ := http.NewRequest("POST", base+"/x", nil)
		req.Body, _ = body()
		req.GetBody, req.ContentLength = body, 5
		res, err := p.RoundTrip(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if got != "whole" {
			t.Errorf("%q", got)
		}
	}
	if p.backends[0].restUntil.Load() == 0 {
		t.Error("the one that is gone was never asked")
	}
}

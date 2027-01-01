package borgo

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const instanceEnv = "BORGO_TEST_TENANT_INSTANCE"

// TestTenantInstanceProcess is one instance of the app of the tests below, in
// a process of its own: it asks the test for its tenants, and hands it what
// goes on the bus. It ends with the test's end of its stdin.
func TestTenantInstanceProcess(t *testing.T) {
	store := os.Getenv(instanceEnv)
	if store == "" {
		t.Skip("run by the tests of two instances")
	}
	// a connection for each call would use up the machine's ports
	http.DefaultTransport.(*http.Transport).MaxIdleConnsPerHost = 64
	ask := func(by string) func(context.Context, string) (shop, error) {
		return func(ctx context.Context, name string) (shop, error) {
			r, _ := http.NewRequestWithContext(ctx, "GET", store+"/tenant?by="+by+"&name="+name, nil)
			res, err := http.DefaultClient.Do(r)
			if err != nil {
				return shop{}, err
			}
			defer res.Body.Close()
			if res.StatusCode == 404 {
				return shop{}, ErrNoTenant
			}
			var s shop
			return s, json.NewDecoder(res.Body).Decode(&s)
		}
	}
	HandleTenants(ask("host"))
	HandleTenantsByID(ask("id"))
	send := func(message json.RawMessage) error {
		res, err := http.Post(store+"/bus", "application/json", bytes.NewReader(message))
		if err != nil {
			return err
		}
		res.Body.Close()
		if res.StatusCode != 204 {
			return errors.New(res.Status)
		}
		return nil
	}
	f := tenantFanOutFunc(send)
	tenantFanOut.Store(&f)
	pages := newIsr(nil, nil, func(string) {})
	setFrontIsr(pages)
	relay := newWSRelay(wsRelayOptions{dev: true})
	processRelay.Store(relay)
	hub := NewSSEHub()
	// the app's middleware takes a while now and then, so that a change comes
	// often between a request's tenant and its page
	slow := &appMiddleware{wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if rand.IntN(3) == 0 {
				time.Sleep(time.Duration(rand.IntN(15)) * time.Millisecond)
			}
			next.ServeHTTP(w, r)
		})
	}}
	front, _ := tenantFront(t, frontOptions{isr: pages, app: slow})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/-/deliver":
			message, _ := io.ReadAll(r.Body)
			if err := DeliverTenants(message); err != nil {
				http.Error(w, err.Error(), 500)
			}
			return
		case "/-/forget":
			if err := ForgetTenant(r.URL.Query()["name"]...); err != nil {
				http.Error(w, err.Error(), 500)
			}
			return
		case "/ws", "/hub":
			if w, r, ok := serveTenant(w, r, trustAll); ok {
				if r.URL.Path == "/ws" {
					relay.ServeHTTP(w, r)
				} else {
					hub.ServeHTTP(w, r)
				}
			}
			return
		}
		front.ServeHTTP(w, r)
	}))
	fmt.Printf("\ninstance at %s\n", srv.URL)
	io.Copy(io.Discard, os.Stdin)
	srv.CloseClientConnections()
}

type twoInstances struct {
	*shops
	at     [2]string
	client *http.Client
}

// startTwo is two processes on one store and one bus
func startTwo(t *testing.T) *twoInstances {
	t.Helper()
	keep := &http.Transport{MaxIdleConnsPerHost: 64}
	t.Cleanup(keep.CloseIdleConnections)
	two := &twoInstances{client: &http.Client{Transport: keep}, shops: &shops{
		byHost: map[string]string{"a.example": "a", "b.example": "b"},
		origin: map[string]string{"a": "https://v0.a.example", "b": "https://v0.b.example"},
	}}
	db := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/bus" {
			message, _ := io.ReadAll(r.Body)
			for _, at := range two.at {
				res, err := two.client.Post(at+"/-/deliver", "application/json", bytes.NewReader(message))
				if err != nil || res.StatusCode != 200 {
					t.Errorf("the bus: %v %v", res, err)
					w.WriteHeader(500)
					return
				}
				res.Body.Close()
			}
			w.WriteHeader(204)
			return
		}
		find := two.ask
		if r.URL.Query().Get("by") == "id" {
			find = two.byID
		}
		s, err := find(r.Context(), r.URL.Query().Get("name"))
		if err != nil {
			w.WriteHeader(404)
			return
		}
		json.NewEncoder(w).Encode(s)
	}))
	t.Cleanup(db.Close)
	for i := range two.at {
		cmd := exec.Command(os.Args[0], "-test.run=^TestTenantInstanceProcess$", "-test.timeout=2m")
		withoutWindow(cmd)
		cmd.Env = append(os.Environ(), instanceEnv+"="+db.URL, "SESSION_SECRET="+strings.Repeat("k", 40), tenantTTLEnv+"=10m")
		in, _ := cmd.StdinPipe()
		out, _ := cmd.StdoutPipe()
		cmd.Stderr = os.Stderr
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			in.Close()
			over := time.AfterFunc(5*time.Second, func() { cmd.Process.Kill() })
			cmd.Wait()
			over.Stop()
		})
		lines := bufio.NewScanner(out)
		for lines.Scan() && two.at[i] == "" {
			if at, ok := strings.CutPrefix(lines.Text(), "instance at "); ok {
				two.at[i] = at
				break
			}
		}
		if two.at[i] == "" {
			t.Fatal("the instance did not start")
		}
		go io.Copy(io.Discard, out)
	}
	return two
}

func (two *twoInstances) get(t testing.TB, i int, host, path string) (int, http.Header, string) {
	r, _ := http.NewRequest("GET", two.at[i]+path, nil)
	r.Host = host
	res, err := two.client.Do(r)
	if err != nil {
		t.Error(err)
		return 0, http.Header{}, ""
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)
	return res.StatusCode, res.Header, string(body)
}

// ForgetTenant at one instance: the other lets go of the kept page and closes
// the socket and the stream of that tenant, and of no other.
func TestForgetTenantAtOneInstanceReachesWhatIsOpenAtTheOther(t *testing.T) {
	two := startTwo(t)
	type open struct {
		i          int
		host, what string
		over       chan struct{}
	}
	var all []open
	for i := range two.at {
		for _, host := range []string{"a.example", "b.example"} {
			two.get(t, i, host, "/news")
			if _, h, _ := two.get(t, i, host, "/news"); h.Get(cacheStateHeader) != "hit" {
				t.Fatalf("%d %s: %q", i, host, h.Get(cacheStateHeader))
			}
			socket := open{i, host, "socket", make(chan struct{})}
			c := dialTenantAt(t, strings.TrimPrefix(two.at[i], "http://"), host, "orders")
			c.SetDeadline(time.Time{})
			go func() { io.Copy(io.Discard, closeFrame{c}); close(socket.over) }()
			r, _ := http.NewRequest("GET", two.at[i]+"/hub", nil)
			r.Host = host
			res, err := http.DefaultClient.Do(r)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { res.Body.Close() })
			stream := open{i, host, "stream", make(chan struct{})}
			go func() { io.Copy(io.Discard, res.Body); close(stream.over) }()
			all = append(all, socket, stream)
		}
	}
	two.mu.Lock()
	two.origin["a"] = "https://v1.a.example"
	two.mu.Unlock()
	if code, _, body := two.get(t, 0, "a.example", "/-/forget?name=a"); code != 200 {
		t.Fatalf("%d %s", code, body)
	}
	for _, one := range all {
		want, wait := one.host == "a.example", 100*time.Millisecond
		if want {
			wait = 5 * time.Second
		}
		got := false
		select {
		case <-one.over:
			got = true
		case <-time.After(wait):
		}
		if got != want {
			t.Errorf("instance %d, %s of %s: ended %v, want %v", one.i, one.what, one.host, got, want)
		}
	}
	for i := range two.at {
		if _, h, body := two.get(t, i, "a.example", "/news"); h.Get(cacheStateHeader) == "hit" || !strings.Contains(body, "https://v1.a.example") {
			t.Errorf("instance %d: %q %q", i, h.Get(cacheStateHeader), body)
		}
		if _, h, _ := two.get(t, i, "b.example", "/news"); h.Get(cacheStateHeader) != "hit" {
			t.Errorf("instance %d: b's page went with a's", i)
		}
	}
}

// closeFrame reads until a close frame, which is how a socket is told to dial
// again, or the end
type closeFrame struct{ net.Conn }

func (c closeFrame) Read(b []byte) (int, error) {
	n, err := c.Conn.Read(b)
	if bytes.IndexByte(b[:n], 0x88) >= 0 {
		return n, io.EOF
	}
	return n, err
}

// The configuration of two tenants changes again and again, now at one
// instance and now at the other, under load. Whoever asks after ForgetTenant
// returned is never shown what was before it, kept or not, at either.
func TestNoAnswerIsOlderThanTheLastForgetTenantUnderLoad(t *testing.T) {
	two := startTwo(t)
	version := regexp.MustCompile(`id=(\w) origin=https://v(\d+)\.(\w)\.example`)
	// the last change that ForgetTenant has returned for
	var said [2]atomic.Int64
	ids := []string{"a", "b"}
	over := make(chan struct{})
	var asked, hits, old, wrong atomic.Int64
	var wg sync.WaitGroup
	for range 12 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-over:
					return
				case <-time.After(time.Millisecond):
				}
				if old.Load()+wrong.Load() > 0 || t.Failed() {
					return
				}
				of, i := rand.IntN(2), rand.IntN(2)
				least := said[of].Load()
				path := "/news"
				if rand.IntN(4) == 0 {
					path = "/any"
				}
				code, h, body := two.get(t, i, ids[of]+".example", path)
				asked.Add(1)
				if h.Get(cacheStateHeader) == "hit" {
					hits.Add(1)
				}
				m := version.FindStringSubmatch(body)
				if m == nil || m[1] != ids[of] || m[3] != ids[of] {
					if wrong.Add(1) < 5 {
						t.Errorf("%s at %d: %d %q", ids[of], i, code, body)
					}
					continue
				}
				if v, _ := strconv.ParseInt(m[2], 10, 64); v < least && old.Add(1) < 5 {
					t.Errorf("%s%s at %d: version %d (%s), and ForgetTenant had returned for %d", ids[of], path, i, v, h.Get(cacheStateHeader), least)
				}
			}
		}()
	}
	for v := int64(1); (v <= 100 || asked.Load() < 300 || hits.Load() == 0) && v <= 10000 && !t.Failed(); v++ {
		of := rand.IntN(2)
		two.mu.Lock()
		two.origin[ids[of]] = fmt.Sprintf("https://v%d.%s.example", v, ids[of])
		two.mu.Unlock()
		if code, _, body := two.get(t, rand.IntN(2), "a.example", "/-/forget?name="+ids[of]); code != 200 {
			t.Fatalf("%d %s", code, body)
		}
		said[of].Store(v)
		time.Sleep(time.Duration(rand.IntN(20)) * time.Millisecond)
	}
	close(over)
	wg.Wait()
	t.Logf("%d asked, %d from the cache, %d older than they may be, %d of another", asked.Load(), hits.Load(), old.Load(), wrong.Load())
	if hits.Load() == 0 || asked.Load() < 300 {
		t.Error("nothing was proved: too few requests, or none answered from the cache")
	}
}

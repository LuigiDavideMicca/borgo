package borgo

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

type shopConfig struct {
	Name string `json:"name"`
}

type shopSecrets struct{ StripeKey string }

type shop = Tenant[shopConfig, shopSecrets]

// shops is an app's table of customers, changed while it runs
type shops struct {
	mu     sync.Mutex
	byHost map[string]string
	origin map[string]string
	down   error
	asked  []string
	calls  atomic.Int64
	hold   chan struct{}
}

func (s *shops) ask(ctx context.Context, host string) (shop, error) {
	s.calls.Add(1)
	s.mu.Lock()
	hold := s.hold
	s.asked = append(s.asked, host)
	s.mu.Unlock()
	if hold != nil {
		select {
		case <-hold:
		case <-ctx.Done():
			return shop{}, ctx.Err()
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.down != nil {
		return shop{}, s.down
	}
	id := s.byHost[host]
	if id == "" {
		return shop{}, ErrNoTenant
	}
	return s.of(id), nil
}

func (s *shops) of(id string) shop {
	return shop{ID: id, Origin: s.origin[id], Public: shopConfig{Name: "shop " + id}, Private: shopSecrets{"sk_" + id}, Theme: map[string]string{"--brand": "#0b7a75"}}
}

func (s *shops) byID(_ context.Context, id string) (shop, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, has := range s.byHost {
		if has == id {
			return s.of(id), nil
		}
	}
	return shop{}, ErrNoTenant
}

func (s *shops) set(host, id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if id == "" {
		delete(s.byHost, host)
	} else {
		s.byHost[host] = id
	}
}

func dropTenants() {
	tenants.Store(nil)
	tenant.Set(false)
	tenant.ByID.Store(nil)
	tenantFanOut.Store(nil)
}

func withShops(t testing.TB) *shops {
	t.Helper()
	s := &shops{
		byHost: map[string]string{"a.example": "a", "www.a.example": "a", "b.example": "b"},
		origin: map[string]string{"a": "https://a.example", "b": "https://b.example"},
	}
	dropTenants()
	HandleTenants(s.ask)
	HandleTenantsByID(s.byID)
	t.Cleanup(dropTenants)
	return s
}

// a render service that says which tenant it was told, and calls the api back
// as a loader does
func tenantRenderer(t testing.TB, internal *atomic.Pointer[url.URL]) (*url.URL, *atomic.Int64) {
	t.Helper()
	var shared atomic.Int64
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set(bootHeader, "1")
			json.NewEncoder(w).Encode(map[string]any{"boot": 1, "routes": []map[string]any{
				{"pattern": "/"}, {"pattern": "/news", "seconds": 60, "tags": []string{"news"}}, {"pattern": "/any", "seconds": 60, "anyHost": true},
			}})
			return
		}
		if r.Header.Get(sharedRenderHeader) == "1" {
			shared.Add(1)
		}
		stated := r.Header.Get(tenantHeader)
		name, said, _ := strings.Cut(stated, ".")
		raw, _ := base64.RawURLEncoding.DecodeString(said)
		var of struct {
			ID     string
			Origin string
			Data   shopConfig
		}
		json.Unmarshal(raw, &of)
		api := ""
		if u := internal; u != nil && u.Load() != nil {
			call, _ := http.NewRequest("GET", u.Load().String()+"/api/who", nil)
			call.Header.Set(internalKeyHeader, testInternalKey)
			call.Header.Set(tenantHeader, name)
			if res, err := http.DefaultClient.Do(call); err == nil {
				b, _ := io.ReadAll(res.Body)
				res.Body.Close()
				api = string(b)
			} else {
				api = err.Error()
			}
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, "<html>id=%s origin=%s name=%s host=%s api=%s secret=%v</html>", of.ID, of.Origin, of.Data.Name, r.Host, api, strings.Contains(string(raw), "sk_"))
	}))
	t.Cleanup(renderer.Close)
	u, _ := url.Parse(renderer.URL)
	return u, &shared
}

func whoIs(w http.ResponseWriter, r *http.Request) {
	of, _ := TenantOf(r)
	keys, _ := TenantSecrets[shopSecrets](r.Context())
	io.WriteString(w, of.ID+"/"+keys.StripeKey)
}

func tenantFront(t testing.TB, opts frontOptions) (http.Handler, *atomic.Int64) {
	t.Helper()
	var at atomic.Pointer[url.URL]
	internal := httptest.NewServer(internalHandler(testInternalKey, nil, http.HandlerFunc(whoIs), nil))
	t.Cleanup(internal.Close)
	u, _ := url.Parse(internal.URL)
	at.Store(u)
	renderer, shared := tenantRenderer(t, &at)
	if opts.trusted == nil {
		opts.trusted = trustAll
	}
	return newFrontHandler(http.HandlerFunc(whoIs), opts, renderer, testInternalKey, testRenderWait), shared
}

func TestATenantIsDecidedFromTheHostAndReachesPageLoaderAndApi(t *testing.T) {
	withShops(t)
	front, _ := tenantFront(t, frontOptions{})
	for host, want := range map[string]string{
		"a.example": "id=a origin=https://a.example name=shop a", "www.a.example": "id=a origin=https://a.example", "b.example": "id=b origin=https://b.example",
	} {
		w := hostGet(t, front, "GET", host, "/")
		body := w.Body.String()
		id := strings.TrimPrefix(strings.Fields(want)[0], "id=")
		if w.Code != 200 || !strings.Contains(body, want) || !strings.Contains(body, "api="+id+"/sk_"+id) {
			t.Errorf("%s: %d %q", host, w.Code, body)
		}
		if !strings.Contains(body, "secret=false") {
			t.Errorf("%s: the private configuration was sent to the render service", host)
		}
		if w.Header().Get(tenantHeader) != "" {
			t.Error("the tenant's name reached the client")
		}
		if got := hostGet(t, front, "GET", host, "/api/who").Body.String(); got != id+"/sk_"+id {
			t.Errorf("api at %s: %q", host, got)
		}
	}
	n := 0
	openTenants.Range(func(any, any) bool { n++; return true })
	if n != 0 {
		t.Errorf("%d tenants are held after their pages were answered", n)
	}
}

func TestNothingAClientSendsButTheHostChoosesTheTenant(t *testing.T) {
	withShops(t)
	front, _ := tenantFront(t, frontOptions{})
	forged := base64.RawURLEncoding.EncodeToString([]byte(`{"id":"b","origin":"https://b.example"}`))
	for _, target := range []string{"/", "/api/who", "/?tenant=b", "/api/who?tenant=b"} {
		r := httptest.NewRequest("GET", target, nil)
		r.Host = "a.example"
		for h, v := range map[string]string{
			tenantHeader: "x." + forged, "X-Forwarded-Host": "b.example", "Forwarded": "host=b.example", "X-Tenant": "b", "X-Tenant-Id": "b",
			"X-Original-Host": "b.example", "X-Host": "b.example", "Cookie": "tenant=b", siteHeader: "b",
		} {
			r.Header.Set(h, v)
		}
		w := httptest.NewRecorder()
		front.ServeHTTP(w, r)
		if body := w.Body.String(); w.Code != 200 || (!strings.Contains(body, "id=a ") && body != "a/sk_a") {
			t.Errorf("%s: %d %q", target, w.Code, body)
		}
	}
}

func TestTheFormsOfAHostAreOneName(t *testing.T) {
	s := withShops(t)
	s.set("xn--mnchen-3ya.example", "b")
	s.set("::1", "b")
	front, _ := tenantFront(t, frontOptions{})
	for host, want := range map[string]int{
		"A.Example": 200, "a.example.": 200, "a.example:443": 200, "A.EXAMPLE.:8443": 200,
		"xn--mnchen-3ya.example": 200, "XN--Mnchen-3YA.example": 200, "[::1]:3000": 200, "[::1]": 200, "[0:0:0:0:0:0:0:1]": 200,
		"a.example..": 404, "münchen.example": 404, "a.example@b.example": 404, "a.example/b": 404, "": 404, "a..example": 404,
		"a.example:x": 404, "*.example": 404, strings.Repeat("a.", 130) + "example": 404, "nobody.example": 404, "a.example.evil.example": 404,
	} {
		w := hostGet(t, front, "GET", host, "/")
		if w.Code != want {
			t.Errorf("%q: %d, want %d: %q", host, w.Code, want, w.Body.String())
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, asked := range s.asked {
		if asked != strings.ToLower(asked) || strings.ContainsAny(asked, "[]/@* ") || strings.HasSuffix(asked, ".") || asked == "" {
			t.Errorf("the app was asked about %q", asked)
		}
	}
}

// the target in absolute form and HTTP/2's :authority, through a real server
func TestTheHostOfAnAbsoluteTargetAndOfHTTP2(t *testing.T) {
	withShops(t)
	front, _ := tenantFront(t, frontOptions{})
	srv := httptest.NewUnstartedServer(front)
	srv.EnableHTTP2 = true
	srv.StartTLS()
	defer srv.Close()
	req, _ := http.NewRequest("GET", srv.URL+"/api/who", nil)
	req.Host = "B.example"
	req.Header.Set("Host", "a.example")
	res, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.ProtoMajor != 2 || string(body) != "b/sk_b" {
		t.Errorf("h%d :authority: %d %q", res.ProtoMajor, res.StatusCode, body)
	}
	// both in one request, which no client library writes: :authority is whose
	// it is, and a Host beside it is no second opinion
	for _, c := range []struct{ authority, host, want string }{
		{"b.example", "a.example", "b/sk_b"}, {"b.example", "", "b/sk_b"}, {"", "a.example", "a/sk_a"}, {"nobody.example", "a.example", ""}, {"", "", ""},
	} {
		if status, body := http2Raw(t, srv, c.authority, c.host); body != c.want && (c.want != "" || strings.Contains(body, "sk_")) {
			t.Errorf(":authority %q and host %q: %s %q, want %q", c.authority, c.host, status, body, c.want)
		}
	}
	plain := httptest.NewServer(front)
	defer plain.Close()
	c, err := net.Dial("tcp", plain.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(10 * time.Second))
	// the target's authority is the one that counts (RFC 9112 3.2.2)
	fmt.Fprint(c, "GET http://b.example/api/who HTTP/1.1\r\nHost: a.example\r\nConnection: close\r\n\r\n")
	res, err = http.ReadResponse(bufio.NewReader(c), nil)
	if err != nil {
		t.Fatal(err)
	}
	if body, _ = io.ReadAll(res.Body); string(body) != "b/sk_b" {
		t.Errorf("absolute form: %d %q", res.StatusCode, body)
	}
}

func TestAnUnknownNameIs404AndAnUndecidedOne503(t *testing.T) {
	s := withShops(t)
	front, _ := tenantFront(t, frontOptions{isr: newIsr(nil, nil, func(string) {})})
	for _, target := range []string{"/", "/news", "/api/who", "/assets/x.js", "/__borgo/prefetch?path=/news", "/robots.txt"} {
		w := hostGet(t, front, "GET", "nobody.example", target)
		if w.Code != 404 || strings.Contains(w.Body.String(), "id=") || (w.Header().Get("Cache-Control") != "no-store" && !strings.HasPrefix(target, "/__borgo")) {
			t.Errorf("%s: %d %q %q", target, w.Code, w.Body.String(), w.Header().Get("Cache-Control"))
		}
	}
	if w := hostGet(t, front, "GET", "10.0.0.7:3000", "/healthz"); strings.Contains(w.Body.String(), "nothing is served") {
		t.Error("a monitor that asks by address was refused")
	}
	s.mu.Lock()
	s.down = errors.New("the database is away")
	s.mu.Unlock()
	for range 2 {
		w := hostGet(t, front, "GET", "b.example", "/news")
		if w.Code != 503 || w.Header().Get("Retry-After") == "" || w.Header().Get("Cache-Control") != "no-store" || strings.Contains(w.Body.String(), "id=") || strings.Contains(w.Body.String(), "database") {
			t.Fatalf("undecided: %d %v %q", w.Code, w.Header(), w.Body.String())
		}
	}
	s.mu.Lock()
	s.down = nil
	s.mu.Unlock()
	if w := hostGet(t, front, "GET", "b.example", "/news"); w.Code != 200 {
		t.Errorf("the failure was remembered: %d", w.Code)
	}
}

func TestAnAnswerBorgoCannotKeepApartIsNoAnswer(t *testing.T) {
	for name, bad := range map[string]shop{
		"no id": {}, "an upper case id": {ID: "A"}, "a path": {ID: "a/b"}, "a device": {ID: "nul"}, "a star": {ID: "*"}, "a dot": {ID: "a.b"},
		"an origin with a path": {ID: "a", Origin: "https://a.example/x"}, "an origin that is none": {ID: "a", Origin: "a.example"},
		"a public over the size": {ID: "a", Public: shopConfig{Name: strings.Repeat("x", tenantPublicMost)}},
		"a theme that closes":    {ID: "a", Theme: map[string]string{"--x": "red}</style><script>"}},
		"a theme that loads":     {ID: "a", Theme: map[string]string{"--x": "url(//evil.example/x)"}},
		"a theme that is none":   {ID: "a", Theme: map[string]string{"color": "red"}},
	} {
		dropTenants()
		HandleTenants(func(context.Context, string) (shop, error) { return bad, nil })
		front, _ := tenantFront(t, frontOptions{})
		if w := hostGet(t, front, "GET", "a.example", "/"); w.Code != 503 {
			t.Errorf("%s: %d %q", name, w.Code, w.Body.String())
		}
	}
	dropTenants()
	HandleTenants(func(context.Context, string) (shop, error) { panic("boom") })
	front, _ := tenantFront(t, frontOptions{})
	if w := hostGet(t, front, "GET", "a.example", "/"); w.Code != 503 {
		t.Errorf("a panic: %d", w.Code)
	}
	dropTenants()
}

// every door of a cached page, asked as B after A's copy is there
func TestACachedPageOfOneTenantIsNoOtherTenantsAtAnyDoor(t *testing.T) {
	s := withShops(t)
	for _, byHost := range []bool{false, true} {
		s.mu.Lock()
		if byHost {
			s.origin = map[string]string{}
		}
		s.mu.Unlock()
		tenants.Load().forget("a")
		tenants.Load().forget("b")
		pages := newIsr(nil, nil, func(string) {})
		front, shared := tenantFront(t, frontOptions{isr: pages, cdn: true, ownCSP: true})
		for _, target := range []string{"/news", "/any", "/news?__borgo=props", "/news?__borgo=prefetch", "/news?__borgo=intercept", "/news.md", "/__borgo/card/news.png"} {
			for range 3 {
				for _, id := range []string{"a", "b"} {
					w := hostGet(t, front, "GET", id+".example", target)
					if body := w.Body.String(); w.Code == 200 && !strings.Contains(body, "id="+id+" ") {
						t.Errorf("byHost %v %s asked as %s: %d %q", byHost, target, id, w.Code, body)
					}
				}
			}
		}
		if w := hostGet(t, front, "GET", "b.example", "/news"); w.Header().Get("X-Borgo-Cache") != "hit" {
			t.Errorf("nothing was cached, and nothing was tested: %q", w.Header().Get("X-Borgo-Cache"))
		}
		if shared.Load() == 0 {
			t.Error("no shared render")
		}
		if !byHost {
			if w := hostGet(t, front, "GET", "www.a.example", "/news"); w.Header().Get("X-Borgo-Cache") != "hit" {
				t.Error("two names of one tenant with an Origin have a copy each")
			}
		}
	}
}

func TestTheTagsOfATenantAreItsOwn(t *testing.T) {
	withShops(t)
	var purged []string
	sink := func(p Purge) { purged = append(purged, p.Value) }
	purgeSink.Store(&sink)
	kinds := purgeKinds{tag: true}
	purgeCovered.Store(&kinds)
	defer purgeSink.Store(nil)
	defer purgeCovered.Store(nil)
	pages := newIsr(nil, nil, func(string) {})
	prev := localIsr()
	setFrontIsr(pages)
	defer setFrontIsr(prev)
	front, _ := tenantFront(t, frontOptions{isr: pages, cdn: true, ownCSP: true})
	fill := func() {
		for range 2 {
			hostGet(t, front, "GET", "a.example", "/news")
			hostGet(t, front, "GET", "b.example", "/news")
		}
	}
	state := func(id string) string {
		return hostGet(t, front, "GET", id+".example", "/news").Header().Get("X-Borgo-Cache")
	}
	fill()
	w := hostGet(t, front, "GET", "a.example", "/news")
	if keys := strings.Fields(w.Header().Get(surrogateKeyHeader)); len(keys) != 3 || keys[0] != "tenant:a" || keys[2] != "tenant:a/news" {
		t.Errorf("surrogate keys %q", keys)
	}
	in := func(id string) context.Context {
		ctx, err := InTenant(context.Background(), id)
		if err != nil {
			t.Fatal(err)
		}
		return ctx
	}
	if err := RevalidateTagIn(in("a"), "news"); err != nil {
		t.Fatal(err)
	}
	if state("a") == "hit" || state("b") != "hit" {
		t.Error("a's tag dropped the wrong copies")
	}
	fill()
	if err := RevalidateIn(in("a"), "/news"); err != nil {
		t.Fatal(err)
	}
	if state("a") == "hit" || state("b") != "hit" {
		t.Error("a's path dropped the wrong copies")
	}
	if !slices.Equal(purged, []string{"tenant:a/news", "tenant:a"}) {
		t.Errorf("purged at the cdn: %q", purged)
	}
	fill()
	for what, err := range map[string]error{
		"RevalidateTag": RevalidateTag("news"), "Revalidate": Revalidate("/news"),
		"RevalidateTagIn": RevalidateTagIn(context.Background(), "news"), "RevalidateIn": RevalidateIn(context.Background(), "/news"),
	} {
		if err == nil {
			t.Errorf("%s with no tenant did not fail", what)
		}
	}
	if state("a") != "hit" || state("b") != "hit" {
		t.Error("a refused call dropped something")
	}
	if err := RevalidateTagIn(AcrossTenants(context.Background(), "the catalogue is everybody's"), "news"); err != nil {
		t.Fatal(err)
	}
	if state("a") == "hit" || state("b") == "hit" {
		t.Error("across tenants a copy stayed")
	}
}

func TestHundredsOfMixedRequestsEachGetTheirOwnTenant(t *testing.T) {
	s := withShops(t)
	const many = 25
	for i := range many {
		s.set(fmt.Sprintf("t%d.example", i), fmt.Sprintf("t%d", i))
	}
	front, _ := tenantFront(t, frontOptions{isr: newIsr(nil, nil, func(string) {})})
	var wrong sync.Map
	var wg sync.WaitGroup
	var right atomic.Int64
	for g := range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range 60 {
				n := (g*7 + i*13) % (many + 3)
				id, host := fmt.Sprintf("t%d", n), fmt.Sprintf("t%d.example", n)
				target := []string{"/", "/news", "/any", "/api/who"}[(g+i)%4]
				r := httptest.NewRequest("GET", target, nil)
				r.Host, r.RemoteAddr = host, fmt.Sprintf("10.0.%d.%d:9", g, i)
				w := httptest.NewRecorder()
				front.ServeHTTP(w, r)
				body := w.Body.String()
				ok := w.Code == 200 && (strings.Contains(body, "id="+id+" ") && (target != "/" || strings.Contains(body, "api="+id+"/")) || body == id+"/sk_"+id)
				if n >= many {
					ok = w.Code == 404
				}
				if ok {
					right.Add(1)
				} else {
					wrong.Store(fmt.Sprintf("%s%s: %d %q", host, target, w.Code, body), true)
				}
				if i%20 == 0 {
					ForgetTenant(id)
				}
			}
		}()
	}
	wg.Wait()
	wrong.Range(func(k, _ any) bool { t.Error(k); return true })
	t.Logf("%d answers, each its own tenant's", right.Load())
}

func TestTheLookupAsksOnceAndIsBounded(t *testing.T) {
	s := withShops(t)
	l := tenants.Load()
	now := time.Now()
	var clock atomic.Int64
	l.now = func() time.Time { return now.Add(time.Duration(clock.Load())) }
	ctx := context.Background()
	s.hold = make(chan struct{})
	var wg sync.WaitGroup
	for range 50 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if tn, err := l.resolve(ctx, "a.example", ""); err != nil || tn.ID != "a" {
				t.Errorf("%v %v", tn, err)
			}
		}()
	}
	time.Sleep(50 * time.Millisecond)
	close(s.hold)
	wg.Wait()
	s.mu.Lock()
	s.hold = nil
	s.mu.Unlock()
	if n := s.calls.Load(); n != 1 {
		t.Errorf("one name asked %d times", n)
	}
	// a flood of invented names from one address: bounded, and the known one is still answered
	before, began := s.calls.Load(), time.Now()
	for i := range 200 {
		if _, err := l.resolve(ctx, fmt.Sprintf("x%d.example", i), "203.0.113.9"); !errors.Is(err, ErrNoTenant) {
			t.Fatal(err)
		}
	}
	if n, most := s.calls.Load()-before, tenantMissesPerPeer+int64(time.Since(began)/tenantSlowEvery)+2; n > most {
		t.Errorf("a flood reached the app %d times in %s, over %d", n, time.Since(began), most)
	}
	clock.Store(int64(l.ttl + time.Second))
	if tn, err := l.resolve(ctx, "a.example", "203.0.113.9"); err != nil || tn.ID != "a" {
		t.Errorf("a known name past its time was refused with the flood: %v", err)
	}
	// and the memory of names is one of ten thousand
	for i := range tenantNamesMost + 500 {
		l.none.put(&hostEntry{host: fmt.Sprintf("y%d.example", i), until: now.Add(time.Hour)})
	}
	if n := len(l.none.byHost); n != tenantNamesMost || l.none.order.Len() != n {
		t.Errorf("%d names are remembered", n)
	}
	if _, err := l.resolve(ctx, "a.example", ""); err != nil {
		t.Error("the flood pushed a customer out")
	}
}

func TestADomainThatMovesAndATenantThatGoes(t *testing.T) {
	s := withShops(t)
	pages := newIsr(nil, nil, func(string) {})
	prev := localIsr()
	setFrontIsr(pages)
	defer setFrontIsr(prev)
	front, _ := tenantFront(t, frontOptions{isr: pages})
	hostGet(t, front, "GET", "a.example", "/news")
	hostGet(t, front, "GET", "b.example", "/news")
	s.set("a.example", "b")
	if err := ForgetTenant("a.example"); err != nil {
		t.Fatal(err)
	}
	if body := hostGet(t, front, "GET", "a.example", "/news").Body.String(); !strings.Contains(body, "id=b ") {
		t.Errorf("moved to b: %q", body)
	}
	s.set("b.example", "")
	s.set("a.example", "")
	if err := ForgetTenant("b"); err != nil {
		t.Fatal(err)
	}
	for _, host := range []string{"a.example", "b.example"} {
		for _, target := range []string{"/news", "/api/who"} {
			if w := hostGet(t, front, "GET", host, target); w.Code != 404 {
				t.Errorf("%s%s of a tenant that is gone: %d %q", host, target, w.Code, w.Body.String())
			}
		}
	}
}

func TestAnAnswerOnItsWayWhenTheTenantIsForgottenIsNotKept(t *testing.T) {
	s := withShops(t)
	l := tenants.Load()
	s.hold = make(chan struct{})
	done := make(chan struct{})
	go func() { l.resolve(context.Background(), "a.example", ""); close(done) }()
	for s.calls.Load() == 0 {
		time.Sleep(time.Millisecond)
	}
	ForgetTenant("a")
	close(s.hold)
	<-done
	s.mu.Lock()
	s.hold = nil
	s.mu.Unlock()
	s.set("a.example", "b")
	if tn, err := l.resolve(context.Background(), "a.example", ""); err != nil || tn.ID != "b" {
		t.Errorf("the answer of before the change was kept: %+v %v", tn, err)
	}
}

func TestForgettingReachesTheOtherInstances(t *testing.T) {
	s := withShops(t)
	other := newTenantLookup(tenants.Load().ask)
	var bus []json.RawMessage
	FanOutTenants(func(m json.RawMessage) error { bus = append(bus, m); return nil })
	defer FanOutTenants(nil)
	here := tenants.Load()
	other.resolve(context.Background(), "a.example", "")
	here.resolve(context.Background(), "a.example", "")
	s.set("a.example", "b")
	if err := ForgetTenant("a"); err != nil || len(bus) != 1 {
		t.Fatalf("%v %d", err, len(bus))
	}
	tenants.Store(other)
	if err := DeliverTenants(bus[0]); err != nil {
		t.Fatal(err)
	}
	if tn, _ := other.resolve(context.Background(), "a.example", ""); tn == nil || tn.ID != "b" {
		t.Errorf("the other instance still says %+v", tn)
	}
	if len(bus) != 1 {
		t.Error("a message delivered was sent again")
	}
	if DeliverTenants(json.RawMessage(`{"v":2}`)) == nil {
		t.Error("a message of nobody's was believed")
	}
	FanOutTenants(func(json.RawMessage) error { return errors.New("the bus is down") })
	if err := ForgetTenant("a"); err == nil {
		t.Error("a bus that failed was not said")
	}
}

func TestASessionOfOneTenantIsNobodyAtAnother(t *testing.T) {
	withShops(t)
	t.Setenv("SESSION_SECRET", strings.Repeat("k", 40))
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/in" {
			if err := SetSession(w, map[string]int{"id": 1}, time.Hour); err != nil {
				http.Error(w, err.Error(), 500)
			}
			return
		}
		_, ok := GetSession[map[string]int](r)
		fmt.Fprint(w, ok)
	})
	renderer, _ := tenantRenderer(t, nil)
	front := newFrontHandler(api, frontOptions{trusted: trustAll}, renderer, testInternalKey, testRenderWait)
	w := hostGet(t, front, "GET", "a.example", "/api/in")
	cookies := w.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Domain != "" {
		t.Fatalf("%d %q %+v", w.Code, w.Body.String(), cookies)
	}
	// BORGO_ORIGIN is nobody's here: the tenant's own origin says https
	if !cookies[0].Secure {
		t.Error("the session of a tenant served over https is sent back over plain http")
	}
	ask := func(host string) string {
		r := httptest.NewRequest("GET", "/api/me", nil)
		r.Host = host
		r.AddCookie(cookies[0])
		w := httptest.NewRecorder()
		front.ServeHTTP(w, r)
		return w.Body.String()
	}
	if got := ask("www.a.example"); got != "true" {
		t.Errorf("at its own tenant: %s", got)
	}
	if got := ask("b.example"); got != "false" {
		t.Errorf("a's session at b: %s", got)
	}
	if err := SetSession(httptest.NewRecorder(), 1, time.Hour); !errors.Is(err, ErrTenantMissing) {
		t.Errorf("a session for no tenant: %v", err)
	}
	dropTenants()
	r := httptest.NewRequest("GET", "/", nil)
	r.AddCookie(cookies[0])
	if _, ok := GetSession[map[string]int](r); ok {
		t.Error("a tenant's session is a session in an app with none")
	}
}

func TestLimitsAndSignInsAreCountedPerTenant(t *testing.T) {
	withShops(t)
	store := NewMemoryLimitStore()
	h := LimitWith(LimitOptions{Most: 1, Per: time.Minute, Store: store, Name: "x"})(func(w http.ResponseWriter, r *http.Request) {})
	saved := loginAttempts
	loginAttempts = &attemptLimiter{most: 1, per: time.Minute, now: time.Now, book: map[string]*attemptWindow{}}
	defer func() { loginAttempts = saved }()
	for _, step := range []struct {
		id   string
		want int
	}{{"a", 200}, {"b", 200}, {"a", 429}, {"b", 429}} {
		ctx, err := InTenant(context.Background(), step.id)
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest("GET", "/", nil).WithContext(ctx)
		w := httptest.NewRecorder()
		h(w, r)
		if w.Code != step.want {
			t.Errorf("limit at %s: %d, want %d", step.id, w.Code, step.want)
		}
		if answered, _ := refuseSignIn(httptest.NewRecorder(), r, nil, "c"); answered != (step.want == 429) {
			t.Errorf("sign-in at %s: answered %v", step.id, answered)
		}
	}
	w := httptest.NewRecorder()
	h(w, httptest.NewRequest("GET", "/", nil))
	if w.Code != 503 {
		t.Errorf("a limit for no tenant: %d", w.Code)
	}
}

func TestTheInternalListenerAnswersACallForThePageThatIsOpenAlone(t *testing.T) {
	withShops(t)
	h := internalHandler(testInternalKey, nil, http.HandlerFunc(whoIs), nil)
	ask := func(stated string) (int, string) {
		r := httptest.NewRequest("GET", "/api/who", nil)
		r.Host = "127.0.0.1:1"
		r.Header.Set(internalKeyHeader, testInternalKey)
		if stated != "" {
			r.Header.Set(tenantHeader, stated)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code, w.Body.String()
	}
	ctx, _ := InTenant(context.Background(), "a")
	r, answered := openTenant(httptest.NewRequest("GET", "/", nil).WithContext(ctx))
	name, _ := r.Context().Value(openTenantKey{}).(string)
	if code, body := ask(name); code != 200 || body != "a/sk_a" {
		t.Errorf("%d %q", code, body)
	}
	answered()
	for _, stated := range []string{"", name, "a", "b." + base64.RawURLEncoding.EncodeToString([]byte(`{"id":"b"}`))} {
		if code, body := ask(stated); code != http.StatusMisdirectedRequest || strings.Contains(body, "sk_") {
			t.Errorf("stated %q: %d %q", stated, code, body)
		}
	}
}

func TestTheProxysQuestionIsNoOracle(t *testing.T) {
	s := withShops(t)
	key := strings.Repeat("q", 40)
	t.Setenv(tenantAskKeyEnv, key)
	front, _ := tenantFront(t, frontOptions{})
	ask := func(q string) (int, string) {
		w := hostGet(t, front, "GET", "127.0.0.1:3000", tenantAskPath+q)
		return w.Code, w.Body.String()
	}
	nothing, words := ask("")
	if nothing != 404 {
		t.Fatalf("%d", nothing)
	}
	for _, q := range []string{"?domain=a.example", "?domain=a.example&key=x", "?domain=nobody.example&key=x"} {
		if code, body := ask(q); code != 404 || body != words {
			t.Errorf("%s: %d %q", q, code, body)
		}
	}
	for domain, want := range map[string]int{"a.example": 200, "A.example.": 200, "nobody.example": 404, "::1": 404} {
		if code, _ := ask("?key=" + key + "&domain=" + url.QueryEscape(domain)); code != want {
			t.Errorf("%s: %d, want %d", domain, code, want)
		}
	}
	// as Caddy asks: the setting's address with ?domain= added, by a client
	// that makes a header of what stands before the @
	srv := httptest.NewServer(front)
	defer srv.Close()
	for said, want := range map[string]int{"ask:" + key: 200, "ask:wrong": 404, key: 404, "ask:": 404} {
		res, err := http.Get(strings.Replace(srv.URL, "://", "://"+said+"@", 1) + tenantAskPath + "?domain=a.example")
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != want {
			t.Errorf("asked as %.5s...: %d, want %d", said, res.StatusCode, want)
		}
	}
	s.mu.Lock()
	s.down = errors.New("away")
	s.mu.Unlock()
	if code, _ := ask("?key=" + key + "&domain=b.example"); code != 503 {
		t.Errorf("undecided: %d", code)
	}
	far, _ := tenantFront(t, frontOptions{trusted: []*net.IPNet{}})
	if w := hostGet(t, far, "GET", "a.example", tenantAskPath+"?key="+key+"&domain=a.example"); w.Code != 404 {
		t.Errorf("from no proxy: %d", w.Code)
	}
}

func TestPushesStayInTheirTenant(t *testing.T) {
	withShops(t)
	relay := newWSRelay(wsRelayOptions{dev: true})
	prev := processRelay.Swap(relay)
	defer processRelay.Store(prev)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w, r, ok := serveTenant(w, r, trustAll)
		if ok {
			relay.ServeHTTP(w, r)
		}
	}))
	defer srv.Close()
	a, b := dialTenant(t, srv, "a.example", "orders"), dialTenant(t, srv, "b.example", "orders")
	ctxA, _ := InTenant(context.Background(), "a")
	ctxB, _ := InTenant(context.Background(), "b")
	eventually(t, func() bool {
		n, _ := SubscriberCountIn(ctxA, "orders")
		m, _ := SubscriberCountIn(ctxB, "orders")
		return n == 1 && m == 1
	})
	if err := PushIn(ctxA, "orders", "new", "for a"); err != nil {
		t.Fatal(err)
	}
	if err := PushIn(ctxB, "orders", "new", "for b"); err != nil {
		t.Fatal(err)
	}
	if got := readFrame(t, a); !strings.Contains(got, "for a") {
		t.Errorf("a read %q", got)
	}
	if got := readFrame(t, b); !strings.Contains(got, "for b") {
		t.Errorf("b read %q", got)
	}
	for what, err := range map[string]error{
		"Push": Push("orders", "new", 1), "PushIn": PushIn(context.Background(), "orders", "new", 1),
		"across": PushIn(AcrossTenants(context.Background(), "x"), "orders", "new", 1), "Forget": Forget("orders"),
	} {
		if err == nil {
			t.Errorf("%s with no one tenant did not fail", what)
		}
	}
	// over a bus
	type event struct {
		topic, event string
		data         json.RawMessage
	}
	var sent []event
	FanOut(func(topic, name string, data json.RawMessage) error {
		sent = append(sent, event{topic, name, data})
		return nil
	})
	defer FanOut(nil)
	if err := PushIn(ctxB, "orders", "new", "bus"); err != nil || len(sent) != 1 || sent[0].topic != "tenant:b/orders" {
		t.Fatalf("%v %+v", err, sent)
	}
	if err := Deliver(sent[0].topic, sent[0].event, sent[0].data); err != nil {
		t.Fatal(err)
	}
	if got := readFrame(t, b); !strings.Contains(got, "bus") {
		t.Errorf("b read %q", got)
	}
	if Deliver("orders", "new", json.RawMessage(`1`)) == nil {
		t.Error("an event of no tenant was delivered")
	}
	// a tenant forgotten: its sockets dial again, the other's stay
	ForgetTenant("a")
	if got := readFrame(t, a); got != "" {
		t.Errorf("a's socket stayed open: %q", got)
	}
	if n, _ := SubscriberCountIn(ctxB, "orders"); n != 1 {
		t.Error("b's socket went with a")
	}
	a.Close()
	b.Close()
	eventually(t, func() bool {
		relay.tenants.mu.Lock()
		defer relay.tenants.mu.Unlock()
		return len(relay.tenants.byID) == 0
	})
}

func dialTenant(t *testing.T, srv *httptest.Server, host, topic string, cookies ...string) net.Conn {
	t.Helper()
	return dialTenantAt(t, srv.Listener.Addr().String(), host, topic, cookies...)
}

func dialTenantAt(t *testing.T, addr, host, topic string, cookies ...string) net.Conn {
	t.Helper()
	c, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	c.SetDeadline(time.Now().Add(15 * time.Second))
	fmt.Fprintf(c, "GET /ws?topics=%[1]s HTTP/1.1\r\nHost: %[2]s\r\nOrigin: http://%[2]s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nCookie: %[3]s\r\n\r\n", topic, host, strings.Join(cookies, "; "))
	head := make([]byte, 0, 512)
	one := make([]byte, 1)
	for !strings.HasSuffix(string(head), "\r\n\r\n") {
		if _, err := c.Read(one); err != nil {
			t.Fatalf("%v %q", err, head)
		}
		head = append(head, one[0])
	}
	if !strings.HasPrefix(string(head), "HTTP/1.1 101") {
		t.Fatalf("%s: %q", host, head)
	}
	return c
}

// readFrame is the next text frame, "" for a close
func readFrame(t *testing.T, c net.Conn) string {
	t.Helper()
	head := make([]byte, 2)
	if _, err := io.ReadFull(c, head); err != nil {
		return ""
	}
	n := int(head[1] & 127)
	if n == 126 {
		ext := make([]byte, 2)
		io.ReadFull(c, ext)
		n = int(ext[0])<<8 | int(ext[1])
	}
	body := make([]byte, n)
	if _, err := io.ReadFull(c, body); err != nil || head[0]&15 != 1 {
		return ""
	}
	return string(body)
}

func eventually(t *testing.T, is func() bool) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		if is() {
			return
		}
	}
	t.Fatal("it did not come to be")
}

func TestAnEventStreamIsItsTenants(t *testing.T) {
	withShops(t)
	hub := NewSSEHub()
	defer hub.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if w, r, ok := serveTenant(w, r, trustAll); ok {
			hub.ServeHTTP(w, r)
		}
	}))
	defer srv.Close()
	open := func(host string) *bufio.Reader {
		r, _ := http.NewRequest("GET", srv.URL, nil)
		r.Host = host
		ctx, stop := context.WithTimeout(context.Background(), 10*time.Second)
		t.Cleanup(stop)
		res, err := http.DefaultClient.Do(r.WithContext(ctx))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { res.Body.Close() })
		return bufio.NewReader(res.Body)
	}
	a, b := open("a.example"), open("b.example")
	across := AcrossTenants(context.Background(), "a test")
	eventually(t, func() bool { n, _ := hub.SubscribersIn(across); return n == 2 })
	hub.Publish("x", "of nobody")
	ctxA, _ := InTenant(context.Background(), "a")
	ctxB, _ := InTenant(context.Background(), "b")
	hub.PublishIn(ctxA, "x", "for a")
	hub.PublishIn(ctxB, "x", "for b")
	next := func(b *bufio.Reader) string {
		for {
			line, err := b.ReadString('\n')
			if err != nil || strings.HasPrefix(line, "data:") {
				return line
			}
		}
	}
	if got := next(a); !strings.Contains(got, "for a") {
		t.Errorf("a: %q", got)
	}
	if got := next(b); !strings.Contains(got, "for b") {
		t.Errorf("b: %q", got)
	}
	if hub.PublishIn(context.Background(), "x", 1) == nil {
		t.Error("a publish for no tenant did not fail")
	}
}

func TestUploadsAreInTheirTenantsFolder(t *testing.T) {
	withShops(t)
	dir := t.TempDir()
	u := &Uploads{Dir: dir}
	ctxA, _ := InTenant(context.Background(), "a")
	ctxB, _ := InTenant(context.Background(), "b")
	s, err := u.SaveReaderContext(ctxA, "x.txt", strings.NewReader("of a"), 100)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(dir + "/tenants/a/" + s.Key); err != nil {
		t.Error(err)
	}
	if _, err := u.Open(ctxA, s.Key); err != nil {
		t.Errorf("its own: %v", err)
	}
	if _, err := u.Open(ctxB, s.Key); err == nil {
		t.Error("b opened a's file")
	}
	w := httptest.NewRecorder()
	u.Serve(w, httptest.NewRequest("GET", "/", nil).WithContext(ctxB), s)
	if w.Code != 404 {
		t.Errorf("b was served a's file: %d %q", w.Code, w.Body.String())
	}
	if u.RemoveContext(ctxB, s.Key); u.Remove(s.Key) == nil {
		t.Error("a remove for no tenant did not fail")
	}
	if _, err := u.Save(File{}); err == nil {
		t.Error("a save for no tenant did not fail")
	}
	w = httptest.NewRecorder()
	u.Serve(w, httptest.NewRequest("GET", "/", nil).WithContext(ctxA), s)
	if w.Body.String() != "of a" {
		t.Errorf("b removed a's file: %d", w.Code)
	}
}

func TestAnAppHasSitesOrTenantsAndNotBoth(t *testing.T) {
	withShops(t)
	site := bootSites(t, nil)
	if err := tenantsAtBoot(site.rules.sites); err == nil || !strings.Contains(err.Error(), "sites.ts") {
		t.Errorf("%v", err)
	}
	if err := tenantsAtBoot(nil); err != nil {
		t.Error(err)
	}
	t.Setenv(tenantAskKeyEnv, "short")
	if tenantsAtBoot(nil) == nil {
		t.Error("a short key was taken")
	}
	t.Setenv(tenantAskKeyEnv, "")
	t.Setenv(tenantTTLEnv, "0s")
	if tenantsAtBoot(nil) == nil {
		t.Error("no memory at all was taken")
	}
	dropTenants()
	t.Setenv(tenantTTLEnv, "")
	t.Setenv(tenantAskKeyEnv, strings.Repeat("k", 40))
	if tenantsAtBoot(nil) == nil {
		t.Error("a key to ask nobody was taken")
	}
}

func TestALineOfTheLogNamesTheTenant(t *testing.T) {
	withShops(t)
	for host, want := range map[string]string{"b.example": "b", "nobody.example": ""} {
		label := &routeLabel{}
		r := httptest.NewRequest("GET", "/api/x", nil)
		r.Host = host
		r = r.WithContext(context.WithValue(r.Context(), routeLabelKey{}, label))
		serveTenant(httptest.NewRecorder(), r, nil)
		if label.site != want || label.ofTenant != (want != "") {
			t.Errorf("%s is logged as %q, a tenant's: %v", host, label.site, label.ofTenant)
		}
	}
}

func TestADecisionSeesTheTenant(t *testing.T) {
	withShops(t)
	ctx, _ := InTenant(context.Background(), "a")
	r := httptest.NewRequest("GET", "/", nil).WithContext(ctx)
	if got := subjectOf(r).Tenant(); got != "a" {
		t.Errorf("Subject.Tenant: %q", got)
	}
	if of, ok := TenantFrom(&decisionContext{parent: ctx}); !ok || of.ID != "a" {
		t.Errorf("in the decision's context: %+v", of)
	}
}

func BenchmarkTheDoorWithNoTenants(b *testing.B) {
	dropTenants()
	r := httptest.NewRequest("GET", "/", nil)
	w := httptest.NewRecorder()
	b.ReportAllocs()
	for b.Loop() {
		serveTenant(w, r, nil)
		tenant.Scope(r.Context())
		tenant.From(r.Context())
	}
}

func BenchmarkTheDoorOfATenant(b *testing.B) {
	withShops(b)
	r := httptest.NewRequest("GET", "/", nil)
	r.Host = "a.example"
	b.ReportAllocs()
	for b.Loop() {
		serveTenant(&statusWriter{}, r, nil)
	}
}

func TestADomainIsProvedByARecordOfThisTenantAndThisName(t *testing.T) {
	t.Setenv("SESSION_SECRET", strings.Repeat("k", 40))
	records := map[string][]string{}
	var down error
	saved := lookupTXT
	defer func() { lookupTXT = saved }()
	lookupTXT = func(_ context.Context, name string) ([]string, error) {
		if down != nil {
			return nil, down
		}
		if r := records[name]; r != nil {
			return r, nil
		}
		return nil, &net.DNSError{IsNotFound: true}
	}
	ctx := context.Background()
	proof, err := DomainProof("a", "Shop.Example.")
	if err != nil {
		t.Fatal(err)
	}
	if ok, err := CheckDomain(ctx, "a", "shop.example"); ok || err != nil {
		t.Errorf("no record: %v %v", ok, err)
	}
	records["_borgo.shop.example."] = []string{"v=spf1", proof}
	if ok, err := CheckDomain(ctx, "a", "shop.example"); !ok || err != nil {
		t.Errorf("proved: %v %v", ok, err)
	}
	if ok, _ := CheckDomain(ctx, "b", "shop.example"); ok {
		t.Error("a's record proved the name for b")
	}
	records["_borgo.other.example."] = []string{proof}
	if ok, _ := CheckDomain(ctx, "a", "other.example"); ok {
		t.Error("one name's record proved another")
	}
	t.Setenv("SESSION_SECRET_PREVIOUS", strings.Repeat("k", 40))
	t.Setenv("SESSION_SECRET", strings.Repeat("n", 40))
	if ok, _ := CheckDomain(ctx, "a", "shop.example"); !ok {
		t.Error("a rotation of the key ended every proof")
	}
	down = errors.New("no answer")
	if ok, err := CheckDomain(ctx, "a", "shop.example"); ok || err == nil {
		t.Errorf("a dns that is down: %v %v", ok, err)
	}
	for _, bad := range []string{"", "localhost", "a.localhost", "10.0.0.1", "[::1]", "com", "*.shop.example", "a b.example"} {
		if _, err := DomainProof("a", bad); err == nil {
			t.Errorf("%q can be brought", bad)
		}
	}
}

// A restart with a thousand customers and nothing in memory, behind a proxy
// nobody declared, so that they are all one client: each is asked for once,
// and none is told to come back.
func TestAThousandTenantsAfterABootAreAllAnswered(t *testing.T) {
	for _, together := range []bool{false, true} {
		dropTenants()
		var at, most atomic.Int64
		HandleTenants(func(_ context.Context, host string) (Tenant[noShop, noShop], error) {
			if n := at.Add(1); n > most.Load() {
				most.Store(n)
			}
			defer at.Add(-1)
			if together {
				time.Sleep(5 * time.Millisecond)
			}
			id, real := strings.CutSuffix(host, ".example")
			if !real || strings.HasPrefix(id, "x") {
				return Tenant[noShop, noShop]{}, ErrNoTenant
			}
			return Tenant[noShop, noShop]{ID: id}, nil
		})
		t.Cleanup(dropTenants)
		get := func(host string) int {
			r := httptest.NewRequest("GET", "/", nil)
			r.Host, r.RemoteAddr = host, "203.0.113.9:4000"
			w := httptest.NewRecorder()
			if _, _, ok := serveTenant(w, r, nil); ok {
				return 200
			}
			return w.Code
		}
		var wg sync.WaitGroup
		var refused atomic.Int64
		for i := range 1000 {
			one := func() {
				if get(fmt.Sprintf("t%d.example", i)) != 200 {
					refused.Add(1)
				}
			}
			if !together {
				one()
				continue
			}
			wg.Add(1)
			go func() { defer wg.Done(); one() }()
		}
		wg.Wait()
		if n := refused.Load(); n != 0 {
			t.Errorf("together %v: %d of 1000 tenants were answered 503", together, n)
		}
		if n := most.Load(); n > tenantLooksAtOnce {
			t.Errorf("%d questions at once, over %d", n, tenantLooksAtOnce)
		}
		if together {
			continue
		}
		// a flood of invented names from that same address, past its budget
		wg.Add(400)
		for i := range 400 {
			go func() { defer wg.Done(); get(fmt.Sprintf("x%d.example", i)) }()
		}
		// a tenant never seen, while it goes on
		for i := range 5 {
			if code := get(fmt.Sprintf("new%d.example", i)); code != 200 {
				t.Errorf("a new tenant during the flood: %d", code)
			}
		}
		// and one that was seen, and forgotten, at once
		tenants.Load().forget("t7")
		began := time.Now()
		if code := get("t7.example"); code != 200 || time.Since(began) > 8*time.Second {
			t.Errorf("a tenant forgotten during the flood: %d after %s", code, time.Since(began))
		}
		wg.Wait()
		for i := range 30 {
			if code := get(fmt.Sprintf("later%d.example", i)); code != 200 {
				t.Errorf("a new tenant after the flood: %d", code)
			}
		}
	}
}

type noShop struct{}

// The certificates of new customers, while somebody opens TLS connections
// under names that do not exist.
func TestInventedNamesDoNotStopTheCertificates(t *testing.T) {
	withShops(t)
	key := strings.Repeat("k", 32)
	t.Setenv(tenantAskKeyEnv, key)
	ask := func(host string) int {
		r := httptest.NewRequest("GET", tenantAskPath+"?key="+key+"&domain="+host, nil)
		r.RemoteAddr = "127.0.0.1:1"
		w := httptest.NewRecorder()
		serveTenantAsk(w, r, trustAll)
		return w.Code
	}
	for i := range tenantMissesPerPeer + 10 {
		if code := ask(fmt.Sprintf("x%d.example", i)); code != 404 {
			t.Fatalf("an invented name: %d", code)
		}
	}
	if code := ask("a.example"); code != 200 {
		t.Errorf("a customer's name after them: %d", code)
	}
}

// A tenant that names no origin is written under the name it was looked up
// by: what else a client puts in the Host makes no copy and no link.
func TestTheOriginOfATenantWithNoneIsTheNameItWasAskedUnder(t *testing.T) {
	s := withShops(t)
	s.origin = map[string]string{}
	s.byHost["2001:db8::1"], s.byHost["a.localhost"] = "a", "a"
	of := func(host string, mine int) string {
		r := httptest.NewRequest("GET", "/", nil)
		r.Host = host
		r = r.WithContext(context.WithValue(r.Context(), http.LocalAddrContextKey, &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: mine}))
		w := httptest.NewRecorder()
		_, r, ok := serveTenant(w, r, nil)
		if !ok {
			return http.StatusText(w.Code)
		}
		return tenant.From(r.Context()).Origin
	}
	for _, c := range []struct{ host, want string }{
		{"a.example", "http://a.example"}, {"A.Example.:80", "http://a.example"}, {"a.example:6666", "http://a.example"},
		{"a.example:3000", "http://a.example"}, {"[2001:db8::1]:6666", "http://[2001:db8::1]"},
		// on this machine the port it was opened on is part of the address
		{"a.localhost:3000", "http://a.localhost:3000"}, {"a.localhost:6666", "http://a.localhost"},
	} {
		if got := of(c.host, 3000); got != c.want {
			t.Errorf("%s: %s, want %s", c.host, got, c.want)
		}
	}
	t.Setenv("BORGO_DEV", "1")
	if got := of("a.example:6666", 3000); got != "http://a.example:6666" {
		t.Errorf("under borgo dev: %s", got)
	}
}

// What one tenant can fill, it fills with what is its own.
func TestATenantsCopiesDoNotEvictAnothers(t *testing.T) {
	c := newPageCache(nil)
	c.budget = 1 << 20
	page := func(id, path string) (string, *cachedPage) {
		return tenant.ScopeOf(id) + keyHostSep + path, &cachedPage{body: []byte(strings.Repeat("x", 1000)), tags: []string{tenantTag(id)}}
	}
	for i := range 3 {
		c.store(page("b", fmt.Sprintf("/p%d", i)))
	}
	c.store(page("b", "/list?page=1"))
	for i := range 3 * maxCachedPages {
		c.store(page("a", fmt.Sprintf("/x%d", i)))
	}
	if n := len(c.byTag["tenant:b"]); n != 4 {
		t.Errorf("%d of b's four copies are left", n)
	}
	if c.size() != maxCachedPages {
		t.Errorf("%d copies", c.size())
	}
	// by weight too
	key, big := page("a", "/big")
	big.body = []byte(strings.Repeat("y", 900<<10))
	c.store(key, big)
	if n := len(c.byTag["tenant:b"]); n != 4 || c.bytes > c.budget {
		t.Errorf("%d of b's four copies are left, %d bytes", n, c.bytes)
	}
	for key := range c.pages {
		c.remove(key, false)
	}
	if len(c.held) != 0 {
		t.Errorf("%v is still counted", c.held)
	}
}

// An app that cannot say whether a tenant is still there works for none by id:
// not a command, and not a job, which waits and is not given up.
func TestWithNoFunctionByIDNobodyIsWorkedForByID(t *testing.T) {
	s := withShops(t)
	dropTenants()
	HandleTenants(s.ask)
	for _, id := range []string{"a", "gone-for-a-year"} {
		if ctx, err := InTenant(context.Background(), id); err == nil || ctx != nil || errors.Is(err, ErrNoTenant) || !strings.Contains(err.Error(), "BORGO_E7014") {
			t.Errorf("%s: %v %v", id, ctx, err)
		}
	}
}

// A name that waits in the slow lane is not pushed out by a burst the lane
// gets through before that name's wait is over.
func TestABurstTheSlowLaneCanServePushesNobodyOut(t *testing.T) {
	lane := newTenantLanes().slow
	var wg sync.WaitGroup
	waiting := func() int {
		lane.mu.Lock()
		defer lane.mu.Unlock()
		return len(lane.waiting)
	}
	// nothing is begun until everybody is in
	lane.timed = true
	first := make(chan bool, 1)
	go func() {
		ok := lane.take(tenantPlaceWait)
		if ok {
			lane.give()
		}
		first <- ok
	}()
	eventually(t, func() bool { return waiting() == 1 })
	for range 300 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if lane.take(tenantPlaceWait) {
				lane.give()
			}
		}()
	}
	eventually(t, func() bool { return waiting() == 301 || len(first) == 1 })
	lane.mu.Lock()
	lane.timed = false
	lane.pump()
	lane.mu.Unlock()
	if !<-first {
		t.Error("the first name was given up on")
	}
	wg.Wait()
}

func TestTheRecordOfADomainIsOfTheNameAndNotOfWhatWasTyped(t *testing.T) {
	for typed, want := range map[string]string{
		"shop.example.com": "_borgo.shop.example.com", "Shop.Example.COM.": "_borgo.shop.example.com", "xn--mller-kva.example": "_borgo.xn--mller-kva.example",
		"https://shop.example.com/": "", "com": "", "müller.example": "", "*.example.com": "", "": "", "10.0.0.1": "", "a b.example": "", "acme.localhost": "",
	} {
		got, err := DomainRecord(typed)
		if got != want || (err == nil) != (want != "") {
			t.Errorf("%q: %q %v, want %q", typed, got, err, want)
		}
	}
}

// --- each of these has a line of the code that nothing else stood on ---------------

// The header that states a tenant to the render service is nobody's to send:
// not to the app's handlers, and not to the render service of an app with none.
func TestTheHeaderOfATenantIsNobodysToSend(t *testing.T) {
	said := make(chan string, 1)
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { said <- strings.Join(r.Header.Values(tenantHeader), ",") })
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != routesPath {
			api(w, r)
		}
	}))
	defer renderer.Close()
	at, _ := url.Parse(renderer.URL)
	for _, shops := range []bool{false, true} {
		dropTenants()
		if shops {
			withShops(t)
		}
		front := newFrontHandler(api, frontOptions{trusted: trustAll}, at, testInternalKey, testRenderWait)
		alone := apiOnlyHandler(&securityConfig{}, 1<<20, nil, api, nil)
		for name, c := range map[string]struct {
			h    http.Handler
			path string
		}{"the front's api": {front, "/api/x"}, "a page": {front, "/x"}, "an api with no front": {alone, "/api/x"}} {
			if shops && name == "a page" {
				continue // there the front states its own
			}
			r := httptest.NewRequest("GET", c.path, nil)
			r.Host = "a.example"
			r.Header[tenantHeader] = []string{"x.e30", "y.e30"}
			c.h.ServeHTTP(httptest.NewRecorder(), r)
			select {
			case got := <-said:
				if got != "" {
					t.Errorf("tenants %v, %s: the client's %q reached it", shops, name, got)
				}
			case <-time.After(time.Second):
				t.Errorf("tenants %v, %s: not called", shops, name)
			}
		}
		// the second deletion, where the statement is written: a request that
		// reached it by a way of its own has the client's header still
		h := http.Header{tenantHeader: {"x.e30"}}
		stateTenant(context.Background(), h)
		if len(h) != 0 {
			t.Errorf("a request of no tenant states %v", h)
		}
	}
	dropTenants()
}

// The store is down when an answer has aged: undecided, and not as it was.
func TestAnAgedAnswerIsNotGivenWhenTheStoreIsDown(t *testing.T) {
	s := withShops(t)
	front, _ := tenantFront(t, frontOptions{})
	if w := hostGet(t, front, "GET", "a.example", "/api/who"); w.Code != 200 {
		t.Fatal(w.Code)
	}
	l := tenants.Load()
	late := time.Now().Add(l.ttl + time.Second)
	l.mu.Lock()
	l.now = func() time.Time { return late }
	l.mu.Unlock()
	s.mu.Lock()
	s.down = errors.New("the database is away")
	s.mu.Unlock()
	w := hostGet(t, front, "GET", "a.example", "/api/who")
	if w.Code != 503 || w.Header().Get("Retry-After") == "" {
		t.Errorf("%d %q, want a 503 that says when to come back", w.Code, w.Body.String())
	}
	s.mu.Lock()
	s.down = nil
	s.mu.Unlock()
	if w := hostGet(t, front, "GET", "a.example", "/api/who"); w.Code != 200 {
		t.Errorf("the store is back, and a is answered %d", w.Code)
	}
}

// A mirror keeps the pages of one site: it is told to keep none of a tenant's.
func TestAMirrorIsToldToKeepNoTenantsPage(t *testing.T) {
	for _, shops := range []bool{false, true} {
		dropTenants()
		if shops {
			withShops(t)
		}
		front, _ := tenantFront(t, frontOptions{isr: newIsr(nil, nil, func(string) {})})
		var kept string
		for range 2 {
			r := httptest.NewRequest("GET", "/news", nil)
			r.Host = "a.example"
			r = r.WithContext(context.WithValue(r.Context(), mirrorFactsKey{}, &mirrorFacts{name: "fra", proto: "https"}))
			w := httptest.NewRecorder()
			front.ServeHTTP(w, r)
			kept = w.Header().Get("CDN-Cache-Control") + w.Header().Get("Cache-Control")
		}
		if shares := strings.Contains(kept, "s-maxage") || strings.Contains(kept, "public"); shares == shops {
			t.Errorf("tenants %v: a mirror is told %q", shops, kept)
		}
	}
	dropTenants()
}

// ForgetTenant by id takes the tenant's kept pages with it, and nobody else's.
func TestForgettingATenantDropsItsKeptPages(t *testing.T) {
	s := withShops(t)
	pages := newIsr(nil, nil, func(string) {})
	prev := localIsr()
	setFrontIsr(pages)
	defer setFrontIsr(prev)
	front, _ := tenantFront(t, frontOptions{isr: pages})
	state := func(host string) string {
		return hostGet(t, front, "GET", host, "/news").Header().Get(cacheStateHeader)
	}
	for _, host := range []string{"a.example", "b.example"} {
		state(host)
		if got := state(host); got != "hit" {
			t.Fatalf("%s: %q", host, got)
		}
	}
	s.mu.Lock()
	s.origin["a"] = "https://a.example"
	s.mu.Unlock()
	if err := ForgetTenant("a"); err != nil {
		t.Fatal(err)
	}
	if a, b := state("a.example"), state("b.example"); a == "hit" || b != "hit" {
		t.Errorf("after ForgetTenant(a): a %q, b %q", a, b)
	}
}

// An api with no pages decides whose a request is as the front does.
func TestAnApiWithNoFrontDecidesTheTenant(t *testing.T) {
	withShops(t)
	h := apiOnlyHandler(&securityConfig{}, 1<<20, nil, http.HandlerFunc(whoIs), nil)
	for host, want := range map[string]string{"a.example": "a/sk_a", "b.example": "b/sk_b"} {
		if w := hostGet(t, h, "GET", host, "/api/who"); w.Code != 200 || w.Body.String() != want {
			t.Errorf("%s: %d %q", host, w.Code, w.Body.String())
		}
	}
	if w := hostGet(t, h, "GET", "nobody.example", "/api/who"); w.Code != 404 {
		t.Errorf("nobody's: %d", w.Code)
	}
}

// A tenant that names no origin has its addresses written under the name it
// is asked by: one name's copy is not the other's.
func TestAKeptPageWithNoOriginIsOfTheNameItWasAskedUnder(t *testing.T) {
	s := withShops(t)
	s.origin["a"] = ""
	front, _ := tenantFront(t, frontOptions{isr: newIsr(nil, nil, func(string) {})})
	for range 2 {
		for _, host := range []string{"a.example", "www.a.example"} {
			if body := hostGet(t, front, "GET", host, "/news").Body.String(); !strings.Contains(body, "://"+host+" ") {
				t.Errorf("%s: %q", host, body)
			}
		}
	}
}

// Nobody called ForgetTenant: what is open under a name ends when the answer
// has aged and the next question says the name is nobody's, or another's.
func TestWhatIsOpenEndsWhenTheNextAnswerIsAnother(t *testing.T) {
	for name, becomes := range map[string]string{"nobody's": "", "another's": "b", "the same": "a"} {
		t.Run(name, func(t *testing.T) {
			s := withShops(t)
			relay := newWSRelay(wsRelayOptions{dev: true})
			prev := processRelay.Swap(relay)
			defer processRelay.Store(prev)
			hub := NewSSEHub()
			defer hub.Close()
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if w, r, ok := serveTenant(w, r, trustAll); ok {
					if r.URL.Path == "/ws" {
						relay.ServeHTTP(w, r)
					} else if r.URL.Path == "/hub" {
						hub.ServeHTTP(w, r)
					}
				}
			}))
			defer srv.Close()
			get := func(path string) *http.Response {
				r, _ := http.NewRequest("GET", srv.URL+path, nil)
				r.Host = "a.example"
				res, err := http.DefaultClient.Do(r)
				if err != nil {
					t.Fatal(err)
				}
				return res
			}
			stream := get("/hub")
			defer stream.Body.Close()
			dialTenant(t, srv, "a.example", "orders")
			a, _ := InTenant(context.Background(), "a")
			there := func() int {
				n, _ := hub.SubscribersIn(a)
				m, _ := SubscriberCountIn(a, "orders")
				return n + m
			}
			eventually(t, func() bool { return there() == 2 })
			s.set("a.example", becomes)
			l := tenants.Load()
			late := time.Now().Add(l.ttl + time.Second)
			l.mu.Lock()
			l.now = func() time.Time { return late }
			l.mu.Unlock()
			get("/").Body.Close()
			if becomes == "a" {
				time.Sleep(50 * time.Millisecond)
				if n := there(); n != 2 {
					t.Errorf("%d are left of 2 that are still a's", n)
				}
				return
			}
			eventually(t, func() bool { return there() == 0 })
		})
	}
}

// The browser of a visitor of the customer before is told once to let go of
// what is not the new one's, and a page kept for everybody never says it.
func TestAMovedDomainClearsABrowserOnce(t *testing.T) {
	s := withShops(t)
	mw := &appMiddleware{wrap: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ClearSiteData(w, r)
			next.ServeHTTP(w, r)
		})
	}}
	front, _ := tenantFront(t, frontOptions{isr: newIsr(nil, nil, func(string) {}), app: mw, cdn: true})
	ask := func(cookie string) (string, string) {
		r := httptest.NewRequest("GET", "/news", nil)
		r.Host = "a.example"
		if cookie != "" {
			r.Header.Set("Cookie", cookie)
		}
		w := httptest.NewRecorder()
		front.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatal(w.Code)
		}
		for _, c := range w.Result().Cookies() {
			if c.Name == "__Host-borgo_cleared" {
				if got := w.Header().Get("Cache-Control"); got != "private, no-store" {
					t.Errorf("one browser's answer may be kept for others: %q (%s)", got, w.Header().Get(cacheStateHeader))
				}
				return w.Header().Get("Clear-Site-Data"), c.Name + "=" + c.Value
			}
		}
		return w.Header().Get("Clear-Site-Data"), ""
	}
	said, cookie := ask("")
	if said != `"storage"` || cookie != "__Host-borgo_cleared=a" {
		t.Fatalf("the first visit: %q %q", said, cookie)
	}
	if again, set := ask(cookie); again != "" || set != "" {
		t.Errorf("the second visit is told again: %q %q", again, set)
	}
	s.set("a.example", "b")
	ForgetTenant("a.example")
	if said, set := ask(cookie); said == "" || set != "__Host-borgo_cleared=b" {
		t.Errorf("moved to b: %q %q", said, set)
	}
	// plain http, and an app with no tenants
	r := httptest.NewRequest("GET", "/", nil)
	for _, of := range []*tenant.T{nil, {ID: "a", Origin: "http://a.localhost:3000"}} {
		ctx := context.Background()
		if of != nil {
			ctx = tenant.With(ctx, of)
		}
		w := httptest.NewRecorder()
		if ClearSiteData(w, r.WithContext(ctx)) || len(w.Header()) != 0 {
			t.Errorf("%v: %v", of, w.Header())
		}
	}
}

// http2Raw is GET /api/who in frames written by hand, each field a literal
// with no index and no huffman (RFC 7541 6.2.2)
func http2Raw(t *testing.T, srv *httptest.Server, authority, host string) (status, body string) {
	t.Helper()
	c, err := tls.Dial("tcp", srv.Listener.Addr().String(), &tls.Config{InsecureSkipVerify: true, NextProtos: []string{"h2"}})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(10 * time.Second))
	frame := func(kind, flags byte, stream uint32, payload []byte) {
		head := []byte{byte(len(payload) >> 16), byte(len(payload) >> 8), byte(len(payload)), kind, flags, 0, 0, 0, 0}
		binary.BigEndian.PutUint32(head[5:], stream)
		c.Write(append(head, payload...))
	}
	var fields []byte
	field := func(name, value string) {
		fields = append(fields, 0, byte(len(name)))
		fields = append(append(fields, name...), byte(len(value)))
		fields = append(fields, value...)
	}
	field(":method", "GET")
	field(":scheme", "https")
	field(":path", "/api/who")
	if authority != "" {
		field(":authority", authority)
	}
	if host != "" {
		field("host", host)
	}
	io.WriteString(c, "PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n")
	frame(4, 0, 0, nil)    // settings
	frame(1, 5, 1, fields) // headers, the last, and all of them
	r := bufio.NewReader(c)
	for {
		head := make([]byte, 9)
		if _, err := io.ReadFull(r, head); err != nil {
			return "closed", body
		}
		payload := make([]byte, int(head[0])<<16|int(head[1])<<8|int(head[2]))
		if _, err := io.ReadFull(r, payload); err != nil || binary.BigEndian.Uint32(head[5:]) != 1 {
			continue
		}
		switch head[3] {
		case 0:
			body += string(payload)
		case 3:
			return "reset", body
		}
		if head[4]&1 != 0 {
			return "answered", body
		}
	}
}

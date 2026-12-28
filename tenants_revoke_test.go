package borgo

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// sessionAt is the cookie of account id at a tenant, as a browser sends it
func sessionAt(t *testing.T, of string, id int) string {
	t.Helper()
	w := writerOf{httptest.NewRecorder(), &tenant.T{ID: of, Origin: "https://" + of + ".example"}}
	if err := SetSession(w, cookieWho{id}, time.Hour); err != nil {
		t.Fatal(err)
	}
	c := w.Result().Cookies()[0]
	return c.Name + "=" + c.Value
}

// Account 7 of a and account 7 of b are two people. What one tenant revokes,
// by whichever call, is its own; the other's socket and stream stay, and the
// app's match is not even asked about them.
func TestARevocationIsOfOneTenant(t *testing.T) {
	t.Setenv("SESSION_SECRET", strings.Repeat("s", 32))
	withShops(t)
	clearForgetFors()
	t.Cleanup(clearForgetFors)
	key := func(raw json.RawMessage) (string, bool) {
		var who cookieWho
		json.Unmarshal(raw, &who)
		if who.ID == 0 {
			return "", true
		}
		return string(rune('0' + who.ID)), true
	}
	readerKey.Store(&key)
	t.Cleanup(func() { readerKey.Store(nil) })
	relay := newWSRelay(wsRelayOptions{dev: true})
	prev := processRelay.Swap(relay)
	defer processRelay.Store(prev)
	hub := NewSSEHub()
	hub.Keep(KeepOptions{Events: 8, For: time.Minute})
	defer hub.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w, r, ok := serveTenant(w, r, trustAll)
		switch {
		case !ok:
		case r.URL.Path == "/ws":
			relay.ServeHTTP(w, r)
		default:
			hub.ServeHTTP(w, r)
		}
	}))
	defer srv.Close()
	ctx := map[string]context.Context{}
	for _, id := range []string{"a", "b"} {
		ctx[id], _ = InTenant(context.Background(), id)
	}
	everywhere := AcrossTenants(context.Background(), "a test")
	stream := func(id string) chan struct{} {
		r, _ := http.NewRequest("GET", srv.URL+"/events", nil)
		r.Host = id + ".example"
		r.Header.Set("Cookie", sessionAt(t, id, 7))
		c, stop := context.WithTimeout(context.Background(), 20*time.Second)
		t.Cleanup(stop)
		res, err := http.DefaultClient.Do(r.WithContext(c))
		if err != nil {
			t.Fatal(err)
		}
		ended := make(chan struct{})
		go func() {
			defer close(ended)
			defer res.Body.Close()
			for b := bufio.NewReader(res.Body); ; {
				if _, err := b.ReadString('\n'); err != nil {
					return
				}
			}
		}()
		return ended
	}
	asked := map[string]int{}
	match := func(who cookieWho) bool { asked["match"]++; return who.ID == 7 }
	var told json.RawMessage
	FanOutForget(func(cut json.RawMessage) error { told = cut; return nil })
	defer FanOutForget(nil)
	for _, c := range []struct {
		name string
		do   func() error
		// whether a's go, and b's
		a, b bool
		// streams of a kept hub are ended too
		streams bool
	}{
		{"DisconnectIn", func() error {
			n, err := DisconnectIn(ctx["a"], func(who cookieWho, _ []string) bool { return match(who) })
			if n != 1 {
				t.Errorf("DisconnectIn closed %d", n)
			}
			return err
		}, true, false, false},
		{"ForgetForIn", func() error { _, err := ForgetForIn(ctx["a"], match); return err }, true, false, true},
		{"ForgetReadersIn", func() error { return ForgetReadersIn(ctx["a"], "7") }, true, false, true},
		{"hub.ForgetIn", func() error { return hub.ForgetIn(ctx["a"]) }, false, false, true},
		{"DeliverForget of a", func() error {
			if err := ForgetReadersIn(ctx["a"], "7"); err != nil {
				return err
			}
			// as another instance would have sent it
			return DeliverForget(json.RawMessage(strings.Replace(string(told), `"from":"`, `"from":"other-`, 1)))
		}, true, false, true},
		{"ForgetForIn, across", func() error { _, err := ForgetForIn(everywhere, match); return err }, true, true, true},
		{"ForgetReadersIn, across", func() error { return ForgetReadersIn(everywhere, "7") }, true, true, true},
		{"hub.ForgetIn, across", func() error { return hub.ForgetIn(everywhere) }, false, false, true},
		{"Disconnect", func() error {
			Disconnect(func(who cookieWho, _ []string) bool { return match(who) })
			return nil
		}, false, false, false},
		{"ForgetFor", func() error { ForgetFor(match); return nil }, false, false, false},
		{"hub.Forget", func() error { hub.Forget(); return nil }, false, false, false},
	} {
		dialTenant(t, srv, "a.example", "orders", sessionAt(t, "a", 7))
		dialTenant(t, srv, "b.example", "orders", sessionAt(t, "b", 7))
		sa, sb := stream("a"), stream("b")
		count := func(id string) int { n, _ := SubscriberCountIn(ctx[id], "orders"); return n }
		eventually(t, func() bool {
			n, _ := hub.SubscribersIn(everywhere)
			return count("a") == 1 && count("b") == 1 && n == 2
		})
		before := asked["match"]
		if err := c.do(); err != nil {
			t.Errorf("%s: %v", c.name, err)
		}
		ended := func(ch chan struct{}, want bool) bool {
			wait := 100 * time.Millisecond
			if want {
				wait = 5 * time.Second
			}
			select {
			case <-ch:
				return true
			case <-time.After(wait):
				return false
			}
		}
		across := strings.HasSuffix(c.name, "across")
		if got := ended(sa, c.streams); got != c.streams {
			t.Errorf("%s: a's stream ended %v, want %v", c.name, got, c.streams)
		}
		if got := ended(sb, c.streams && across); got != (c.streams && across) {
			t.Errorf("%s: b's stream ended %v, want %v", c.name, got, c.streams && across)
		}
		if got := count("a") == 0; got != c.a {
			t.Errorf("%s: a's socket closed %v, want %v", c.name, got, c.a)
		}
		if got := count("b") == 0; got != c.b {
			t.Errorf("%s: b's socket closed %v, want %v", c.name, got, c.b)
		}
		if n := asked["match"] - before; !across && n > 2 {
			t.Errorf("%s: the match was asked of %d sessions, and a has two open", c.name, n)
		}
		// everybody out before the next
		DisconnectIn(everywhere, func(cookieWho, []string) bool { return true })
		hub.ForgetIn(everywhere)
		eventually(t, func() bool { n, _ := hub.SubscribersIn(everywhere); return count("a")+count("b")+n == 0 })
		clearForgetFors()
	}
	if err := ForgetReaders("7"); err == nil {
		t.Error("ForgetReaders of no tenant did not fail")
	}
	for name, err := range map[string]error{
		"DisconnectIn": func() error {
			_, err := DisconnectIn(context.Background(), func(cookieWho, []string) bool { return true })
			return err
		}(),
		"ForgetForIn":     func() error { _, err := ForgetForIn(context.Background(), match); return err }(),
		"ForgetReadersIn": ForgetReadersIn(context.Background(), "7"),
		"hub.ForgetIn":    hub.ForgetIn(context.Background()),
	} {
		if err == nil {
			t.Errorf("%s of no tenant did not fail", name)
		}
	}
}

// One tenant that calls it past the bound ends its own readers' tokens.
func TestTheBoundOfForgetForIsATenantsOwn(t *testing.T) {
	withShops(t)
	clearForgetFors()
	t.Cleanup(clearForgetFors)
	a, _ := InTenant(context.Background(), "a")
	for range forgetForMost + 1 {
		if _, err := ForgetForIn(a, func(cookieWho) bool { return false }); err != nil {
			t.Fatal(err)
		}
	}
	who := []byte(`{"ID":1}`)
	if forgottenFor("a", who, true) == 0 {
		t.Error("a's own were not widened")
	}
	if forgottenFor("b", who, true) != 0 {
		t.Error("b's readers refetch for what a did")
	}
	ForgetForIn(AcrossTenants(context.Background(), "a test"), func(who cookieWho) bool { return who.ID == 1 })
	if forgottenFor("b", who, true) == 0 {
		t.Error("across tenants did not reach b")
	}
}

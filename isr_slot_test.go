package borgo

import (
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// A slot whose loader failed leaves a document that is a 200, with the slot's
// error state in it (2.0). The render service marks it as it marks a render
// whose suspense boundary threw, and the front treats it the same way: the
// one hiccup is not kept for everybody - not for the page's revalidate, and
// not for good under revalidate "manual". Visitors are rendered for, each
// their own, until the refusal's window is over; the whole render after it
// is the copy
func TestIsrADocumentWithAFailedSlotIsNeverTheKeptCopy(t *testing.T) {
	for name, policy := range map[string]*isrPolicy{"timed": {seconds: 300}, "manual": {manual: true}} {
		t.Run(name, func(t *testing.T) {
			var renders int32
			render := func(r *http.Request) (int, http.Header, string, error) {
				_, h, _ := plainPage("")(r)
				if atomic.AddInt32(&renders, 1) == 1 {
					h.Set(renderErroredHeader, "the slot (@team) failed to load")
					return 200, h, "<html>team: resting</html>", nil
				}
				return 200, h, "<html>team: 3 online</html>", nil
			}
			said := make(chan string, 8)
			i := newIsr(render, nil, func(l string) { said <- l })
			clock := time.Now()
			i.now = func() time.Time { return clock }
			if _, out := serve(t, i, policy, "/dashboard"); out != isrBypass {
				t.Fatalf("the document with the failed slot: outcome %v, want a bypass", out)
			}
			select {
			case line := <-said:
				if !strings.Contains(line, "the slot (@team) failed to load") {
					t.Errorf("the reason was not said: %q", line)
				}
			case <-time.After(30 * time.Second):
				t.Error("nothing was said of the refusal")
			}
			// nothing of it is served to the next visitor: theirs is a render of their own
			if w, out := serve(t, i, policy, "/dashboard"); out != isrBypass || w.Body.Len() != 0 {
				t.Fatalf("the next visitor: outcome %v, body %q", out, w.Body.String())
			}
			if policy.manual {
				return
			}
			clock = clock.Add(301 * time.Second)
			w, out := serve(t, i, policy, "/dashboard")
			if out != isrServed || !strings.Contains(w.Body.String(), "3 online") {
				t.Fatalf("after the window: outcome %v, body %q", out, w.Body.String())
			}
			if w, _ = serve(t, i, policy, "/dashboard"); !strings.Contains(w.Body.String(), "3 online") || atomic.LoadInt32(&renders) != 2 {
				t.Errorf("the whole render was not kept: %d renders, body %q", atomic.LoadInt32(&renders), w.Body.String())
			}
		})
	}
}

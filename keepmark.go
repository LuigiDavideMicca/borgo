package borgo

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
)

// The api's half of borgo-framework/keep (docs/design/component-cache.md). A
// component that is drawn to be kept asks the api as nobody, and says that it
// is a fill. What its handler asks of the request all the same - who is
// signed in, a permission, the language, where from - is written down, and
// said on the answer: the render service then knows what to refuse.

const (
	// on a call of a fill, from the render service and past the boot key
	fillHeader = "X-Borgo-Fill"
	// on its answer: what was read, or "-". An answer without it was not
	// watched, and the render service keeps nothing made with it
	readHeader = "X-Borgo-Read"
	// a held answer longer than this is let go, and says that it was not
	// watched to its end
	fillAnswerCap = 8 << 20
	readUnwatched = "unwatched"
	// on a shared render: a component of the page was not kept, and why, so
	// neither is the page
	unkeptHeader = "X-Borgo-Unkept"
)

type keptFillKey struct{}

type fillMark struct {
	mu   sync.Mutex
	read []string
}

// whether any fill was ever asked for: in an app that keeps no component a
// read costs this and nothing else
var anyFill atomic.Bool

// IsFill says whether a request is the api call of a component that is being
// drawn to be kept (borgo-framework/keep), and so for everybody its key
// names. A middleware that reads the session of every request marks every
// answer as one visitor's, and then nothing is kept: it skips these. The call
// has no cookie, unless the component declares per: ["visitor"]; what a
// middleware refuses without a session it must go on refusing.
//
//	func Middleware(next http.Handler) http.Handler {
//		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
//			if !borgo.IsFill(r) {
//				logVisit(borgo.GetSession[User](r))
//			}
//			next.ServeHTTP(w, r)
//		})
//	}
//
// New in 2.0.
func IsFill(r *http.Request) bool { return keptFill(r.Context()) != nil }

func keptFill(ctx context.Context) *fillMark {
	if !anyFill.Load() {
		return nil
	}
	m, _ := ctx.Value(keptFillKey{}).(*fillMark)
	return m
}

// noteRead writes down what a handler asked of the request a fill made
func noteRead(ctx context.Context, what string) {
	m := keptFill(ctx)
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if !contains(m.read, what) {
		m.read = append(m.read, what)
	}
}

// notePermission is noteRead of an action, on each thing it was asked about
func notePermission(ctx context.Context, action string, resources []string) {
	if keptFill(ctx) == nil {
		return
	}
	for _, resource := range resources {
		asked, _ := json.Marshal([2]string{action, resource})
		noteRead(ctx, "permission:"+url.PathEscape(string(asked)))
	}
}

// noteTypeScript hands on what a route of TypeScript says it read. A render
// process that says nothing watched nothing
func noteTypeScript(ctx context.Context, said string) {
	if said == "" {
		said = readUnwatched
	}
	for _, one := range strings.Split(said, ",") {
		if one != "-" {
			noteRead(ctx, one)
		}
	}
}

func (m *fillMark) said() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.read) == 0 {
		return "-"
	}
	return strings.Join(m.read, ",")
}

// watchFill answers a call of a fill: the whole answer is held until the
// handler is done, so that what it reads after its first byte is said too.
// Called past the boot key; anybody else's header was dropped at the door.
func watchFill(w http.ResponseWriter, r *http.Request, next http.Handler) {
	if r.Header.Get(fillHeader) == "" {
		next.ServeHTTP(w, r)
		return
	}
	r.Header.Del(fillHeader)
	anyFill.Store(true)
	mark := &fillMark{}
	held := &heldAnswer{to: w}
	next.ServeHTTP(held, r.WithContext(context.WithValue(r.Context(), keptFillKey{}, mark)))
	held.end(mark.said())
}

// heldAnswer is the answer of a fill's call, held whole. No Unwrap: what it
// wraps would let a handler write past it.
type heldAnswer struct {
	to     http.ResponseWriter
	status int
	body   bytes.Buffer
	// over the cap: written through from there on
	through bool
}

func (h *heldAnswer) Header() http.Header { return h.to.Header() }

func (h *heldAnswer) WriteHeader(status int) {
	if h.status == 0 && status >= 200 {
		h.status = status
	}
}

func (h *heldAnswer) Write(p []byte) (int, error) {
	h.WriteHeader(http.StatusOK)
	if !h.through && h.body.Len()+len(p) > fillAnswerCap {
		h.through = true
		h.send(readUnwatched)
	}
	if h.through {
		return h.to.Write(p)
	}
	return h.body.Write(p)
}

// a handler that streams asks for this, and is answered at its end
func (h *heldAnswer) Flush() {}

func (h *heldAnswer) end(read string) {
	if !h.through {
		h.WriteHeader(http.StatusOK)
		h.send(read)
	}
}

func (h *heldAnswer) send(read string) {
	h.to.Header().Set(readHeader, read)
	h.to.WriteHeader(h.status)
	h.to.Write(h.body.Bytes())
	h.body = bytes.Buffer{}
}

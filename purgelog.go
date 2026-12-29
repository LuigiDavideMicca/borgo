package borgo

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// The purges, for the components the render processes keep (keepmark.go). The
// front numbers them and says the number on every request it sends to a render
// process, and on every answer of its api; a process that is behind asks for
// what it missed before it looks anything up. So nothing is pushed, and once
// RevalidateTag has returned no later request is given the old component.
//
// The number is this process's and no build's: during a borgo reload the old
// build and the new are told of the same purges.

const (
	// <epoch>.<number>: another epoch is another process's count
	purgedHeader = "X-Borgo-Purged"
	purgedPath   = "/__borgo/purged"
	purgesHeld   = 1024
	// on a shared render: for how many milliseconds the components in it are good,
	// "-" for as long as nothing is purged, and their tags
	keptHeader = "X-Borgo-Kept"
)

// onePurge names what was purged: the tag, or everything when it has none, of
// one tenant, or of the whole app when it names none
type onePurge struct {
	Tenant string `json:"tenant,omitempty"`
	Tag    string `json:"tag,omitempty"`
}

type purgeLog struct {
	// set once a render service said that it keeps components: until then
	// nothing is written down and no header is sent
	on    atomic.Bool
	mu    sync.Mutex
	epoch string
	n     uint64
	last  []onePurge
}

var purges purgeLog

func (l *purgeLog) start() {
	if l.on.Load() {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.epoch == "" {
		b := make([]byte, 8)
		rand.Read(b)
		l.epoch = hex.EncodeToString(b)
	}
	l.on.Store(true)
}

// note is called before the pages are dropped: a page rendered in between
// would otherwise be made of the old component, and be kept as new
func (l *purgeLog) note(tenant, tag string) {
	if !l.on.Load() {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.n++
	if len(l.last) >= 2*purgesHeld {
		l.last = append([]onePurge(nil), l.last[len(l.last)-purgesHeld+1:]...)
	}
	l.last = append(l.last, onePurge{tenant, tag})
}

// stated is the header's value, "" in an app that keeps no component
func (l *purgeLog) stated() string {
	if !l.on.Load() {
		return ""
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.epoch + "." + strconv.FormatUint(l.n, 10)
}

// since is what was purged after a number, false when that is not known:
// another process's number, or one too old
func (l *purgeLog) since(stated string) (string, []onePurge, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.epoch + "." + strconv.FormatUint(l.n, 10)
	epoch, number, _ := strings.Cut(stated, ".")
	n, err := strconv.ParseUint(number, 10, 64)
	if err != nil || epoch != l.epoch || n > l.n || l.n-n > uint64(len(l.last)) {
		return now, nil, false
	}
	return now, append([]onePurge{}, l.last[len(l.last)-int(l.n-n):]...), true
}

// keptParts is what a shared render says of the components in it: the page is
// made from what they are made from, and is good for as long as the first
type keptParts struct {
	tenant string
	tags   []string
	lasts  time.Duration // negative for no end
	any    bool
}

func keptIn(h http.Header, of *tenant.T) keptParts {
	lasts, said, found := strings.Cut(h.Get(keptHeader), ";")
	if !found {
		return keptParts{}
	}
	p := keptParts{any: true, lasts: -1}
	if lasts != "-" {
		// what cannot be read is old at once
		ms, _ := strconv.Atoi(lasts)
		p.lasts = time.Duration(max(0, ms)) * time.Millisecond
	}
	raw, _ := url.PathUnescape(said)
	json.Unmarshal([]byte(raw), &p.tags)
	if of != nil {
		p.tenant = of.ID
	}
	return p
}

// join gives a copy the tags and the end of its parts
func (p keptParts) join(entry *cachedPage) {
	if !p.any {
		return
	}
	if p.lasts >= 0 {
		entry.until = entry.storedAt.Add(p.lasts)
	}
	scope := ""
	if p.tenant != "" {
		scope = tenant.ScopeOf(p.tenant)
	}
	// of its own: the list it has is its policy's
	tags := append([]string{}, entry.tags...)
	for _, tag := range p.tags {
		if !contains(tags, scope+tag) {
			tags = append(tags, scope+tag)
		}
	}
	entry.tags = tags
}

// purgedSince: one of them was purged after a number, or nobody can say
func (p keptParts) purgedSince(stated string) bool {
	if !p.any {
		return false
	}
	_, missed, known := purges.since(stated)
	if !known {
		return true
	}
	for _, one := range missed {
		if (one.Tenant == "" || one.Tenant == p.tenant) && (one.Tag == "" || contains(p.tags, one.Tag)) {
			return true
		}
	}
	return false
}

// withParts is the decision for a page with components in it: their tags, and
// no longer than they are good for. Nil where a purge of a tag of theirs would
// not reach the copy further out
func (e *edgeShare) withParts(entry *cachedPage, now time.Time) *edgeShare {
	if entry.until.IsZero() && len(entry.tags) == len(e.tags) {
		return e
	}
	if e.stale == 0 && len(entry.tags) != len(e.tags) && !e.tagged {
		return nil
	}
	own := *e
	own.tags = entry.tags
	if !entry.until.IsZero() {
		own.seconds = max(1, min(own.seconds, int(entry.until.Sub(now)/time.Second)))
	}
	return &own
}

// servePurged answers a render process, past the boot key
func servePurged(w http.ResponseWriter, r *http.Request) {
	now, missed, known := purges.since(r.URL.Query().Get("since"))
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(map[string]any{"now": now, "known": known, "purges": missed})
}

// statePurged writes the number on a request to a render process
func statePurged(h http.Header) {
	if stated := purges.stated(); stated != "" {
		h.Set(purgedHeader, stated)
	}
}

// tableKeeps reads whether the build of a route table keeps components
func tableKeeps(raw []byte) bool {
	var said struct {
		Keep bool `json:"keep"`
	}
	return json.Unmarshal(raw, &said) == nil && said.Keep
}

// purgeStating says the number on an api answer as it leaves, after what the
// handler purged: the page that is drawn next in the same request sees it
type purgeStating struct {
	http.ResponseWriter
	done bool
}

func (p *purgeStating) WriteHeader(status int) {
	if !p.done && status >= 200 {
		p.done = true
		statePurged(p.Header())
	}
	p.ResponseWriter.WriteHeader(status)
}

func (p *purgeStating) Write(b []byte) (int, error) {
	if !p.done {
		p.WriteHeader(http.StatusOK)
	}
	return p.ResponseWriter.Write(b)
}

func (p *purgeStating) Unwrap() http.ResponseWriter { return p.ResponseWriter }

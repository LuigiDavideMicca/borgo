package borgo

import (
	"bytes"
	"compress/flate"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// A kept page with live parts (borgo-framework/keep, live;
// docs/design/component-cache.md). The render service answers the shared
// render of such a page with a frame in front of it: where its live components
// stand, and what each is asked with. The page is kept in the pieces between
// them, compressed each on its own. A visit is answered with the pieces, and
// the parts are asked of the render service, once, as this visitor: what is
// ready in time stands in its place, what is late comes at the end.

const (
	// on a shared render: the length of the frame its body begins with. On a
	// request to the render service: that it asks for parts, which are in its
	// body. On the answer: "1", they follow; "no", this visitor is not given
	// the copy; "old", it is of another build, and nobody is
	liveHeader = "X-Borgo-Live"
	// on a shared render of a page with a guard: it has no live component
	noLiveHeader = "X-Borgo-No-Live"
	// on the answer for parts: the headers middleware.ts added, by name
	liveAddedHeader = "X-Borgo-Live-Added"
)

// how long the page waits, in all, for parts to stand in their places: from
// the request, or from the word of its guards. A var for the tests alone
var liveInPlace = 100 * time.Millisecond

type livePage struct {
	Build string `json:"build"`
	// its guards are asked for each visitor, before a byte of it is sent
	Guarded bool       `json:"guarded"`
	Parts   []livePart `json:"parts"`
	// where the scripts at its end begin, which the parts may add to
	Tail int             `json:"tail"`
	Page json.RawMessage `json:"page"`
	// of the answer to a navigation, whose parts are lines at its end: the word
	// each line begins with, and how many the copy has
	Lines *struct {
		Token string `json:"token"`
		Count int    `json:"count"`
	} `json:"lines"`

	raw []byte
	// what is before the first part, its fallback, what is before the next
	// ..., what is after the last, and the tail
	pieces []livePiece
}

// livePart: where its fallback stands in the page, and what asks for it
type livePart struct {
	At  int             `json:"at"`
	To  int             `json:"to"`
	Ask json.RawMessage `json:"ask"`
	// what waits for it, in an answer to a navigation
	Number int `json:"number"`
}

// livePiece is a stretch of the page, and the same as whole deflate blocks
// that refer to nothing before them: they can stand after any others
type livePiece struct {
	body, gz     []byte
	bodyAt, gzAt []int
}

// cutLive takes the frame off a shared render that has one
func cutLive(h http.Header, html string) (*livePage, string, error) {
	said := h.Get(liveHeader)
	if said == "" {
		return nil, html, nil
	}
	n, err := strconv.Atoi(said)
	if err != nil || n <= 0 || n > len(html) {
		return nil, html, fmt.Errorf("its frame is not whole")
	}
	live, err := readLive([]byte(html[:n]), len(html)-n)
	return live, html[n:], err
}

func readLive(raw []byte, size int) (*livePage, error) {
	l := &livePage{raw: raw}
	if err := json.Unmarshal(raw, l); err != nil {
		return nil, fmt.Errorf("its frame cannot be read")
	}
	at := 0
	for _, p := range l.Parts {
		if p.At < at || p.To < p.At || len(p.Ask) == 0 || l.Lines != nil && p.Number < 1 {
			return nil, fmt.Errorf("its frame does not fit it")
		}
		at = p.To
	}
	if len(l.Parts) == 0 || l.Tail < at || l.Tail > size {
		return nil, fmt.Errorf("its frame does not fit it")
	}
	return l, nil
}

// cut makes the pieces of body
func (l *livePage) cut(body []byte, nonce string) {
	at := 0
	piece := func(to int) {
		l.pieces = append(l.pieces, deflatePiece(body[at:to:to], nonce))
		at = to
	}
	for _, p := range l.Parts {
		piece(p.At)
		piece(p.To)
	}
	piece(l.Tail)
	piece(len(body))
}

func (l *livePage) weight() (n int64) {
	if l == nil {
		return 0
	}
	n = int64(len(l.raw))
	for _, p := range l.pieces {
		n += int64(len(p.gz))
	}
	return n
}

// one pool for what is kept, one for what is compressed for one visit
var livePieceWriters, livePartWriters sync.Pool

func deflater(pool *sync.Pool, level int, to io.Writer) *flate.Writer {
	if fw, ok := pool.Get().(*flate.Writer); ok {
		fw.Reset(to)
		return fw
	}
	fw, _ := flate.NewWriter(to, level)
	return fw
}

func parkDeflater(pool *sync.Pool, fw *flate.Writer) {
	fw.Reset(io.Discard)
	pool.Put(fw)
}

// deflatePiece is gzipWithSlots for a stretch of a page: it ends on a whole
// byte, and has neither the head nor the checksum of a gzip
func deflatePiece(body []byte, nonce string) livePiece {
	p := livePiece{body: body}
	if len(body) == 0 {
		return p
	}
	slot := []byte(nonce)
	var filler []byte
	if nonce != "" && bytes.Contains(body, slot) {
		at := 0
		for ; at < 256 && bytes.IndexByte(body, byte(at)) >= 0; at++ {
		}
		if at == 256 || len(nonce) > 0xffff {
			// compressed for each visit
			return p
		}
		filler = bytes.Repeat([]byte{byte(at)}, len(nonce))
	}
	buf := isrGzipBuffer()
	defer parkIsrGzipBuffer(buf)
	fw := deflater(&livePieceWriters, flate.DefaultCompression, buf)
	defer parkDeflater(&livePieceWriters, fw)
	rest, seen := body, 0
	for filler != nil {
		at := bytes.Index(rest, slot)
		if at < 0 {
			break
		}
		fw.Write(rest[:at])
		fw.Flush()
		mark := buf.Len()
		fw.Write(filler)
		fw.Flush()
		buf.Truncate(mark)
		buf.Write(storedBlock(len(nonce)))
		p.gzAt = append(p.gzAt, buf.Len())
		buf.WriteString(nonce)
		p.bodyAt = append(p.bodyAt, seen+at)
		seen += at + len(nonce)
		rest = rest[at+len(nonce):]
	}
	fw.Write(rest)
	fw.Flush()
	p.gz = bytes.Clone(buf.Bytes())
	return p
}

// liveOut writes the pieces and what is made between them: as they are, or as
// one gzip whose blocks were compressed apart
type liveOut struct {
	w          http.ResponseWriter
	gzip       bool
	old, fresh string
	buf        bytes.Buffer
	// made since the last piece, and not compressed yet
	made strings.Builder
	sum  uint32
	size uint32
}

func (o *liveOut) begin() {
	if o.gzip {
		o.buf.Write([]byte{0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff})
	}
}

func (o *liveOut) count(b []byte) {
	o.sum = crc32.Update(o.sum, crc32.IEEETable, b)
	o.size += uint32(len(b))
}

func (o *liveOut) piece(p livePiece) {
	if len(p.body) == 0 {
		return
	}
	if !o.gzip || p.gz == nil || len(o.fresh) != len(o.old) {
		body := p.body
		if o.old != "" {
			body = bytes.ReplaceAll(body, []byte(o.old), []byte(o.fresh))
		}
		o.made.Write(body)
		return
	}
	o.settle()
	at := o.buf.Len()
	o.buf.Write(p.gz)
	out, name, from := o.buf.Bytes()[at:], []byte(o.fresh), 0
	for n, slot := range p.bodyAt {
		copy(out[p.gzAt[n]:], name)
		o.count(p.body[from:slot])
		o.count(name)
		from = slot + len(name)
	}
	o.count(p.body[from:])
}

// settle puts what was made in the buffer
func (o *liveOut) settle() {
	if o.made.Len() == 0 {
		return
	}
	made := []byte(o.made.String())
	o.made.Reset()
	if !o.gzip {
		o.buf.Write(made)
		return
	}
	fw := deflater(&livePartWriters, flate.BestSpeed, &o.buf)
	fw.Write(made)
	fw.Flush()
	parkDeflater(&livePartWriters, fw)
	o.count(made)
}

func (o *liveOut) flush() {
	o.settle()
	if o.buf.Len() > 0 {
		o.w.Write(o.buf.Bytes())
		o.buf.Reset()
	}
	http.NewResponseController(o.w).Flush()
}

func (o *liveOut) end() {
	o.settle()
	if o.gzip {
		// an empty block, the last one, and what a gzip ends with
		o.buf.Write([]byte{1, 0, 0, 0xff, 0xff})
		o.buf.Write(binary.LittleEndian.AppendUint32(binary.LittleEndian.AppendUint32(nil, o.sum), o.size))
	}
	o.w.Write(o.buf.Bytes())
}

// liveCounts is what /metrics says of them
var liveCounts struct{ pages, inPlace, late, failed atomic.Int64 }

func renderLiveMetrics(counter func(name, help string, value int64), labelled func(name, help, label string, values map[string]int64)) {
	pages := liveCounts.pages.Load()
	if pages == 0 {
		return
	}
	counter("borgo_live_pages_total", "visits answered with a kept page and live parts drawn for them", pages)
	labelled("borgo_live_parts_total", "live parts of those pages, by how each came: in_place, late - at the end of the page - or failed, whose fallback was shown", "result", map[string]int64{
		"in_place": liveCounts.inPlace.Load(), "late": liveCounts.late.Load(), "failed": liveCounts.failed.Load(),
	})
}

// --- asking for them --------------------------------------------------------

type liveVerdict int

const (
	// nothing was answered
	liveNothing liveVerdict = iota
	// the parts follow
	liveLetIn
	// the copy is not for this visitor, whose page is drawn whole
	liveNo
	// it is of another build
	liveOld
	// something else was: a redirect, a refusal, an error
	liveOther
)

type liveEvent struct {
	part int // -1 for the end of the page, and for the cookie of its forms
	kind string
	html string
}

// liveAsk is one question for the parts of a page, and the writer its answer
// is written to: the request goes the way of any page's, so that the visitor
// it is about is stated by the same code
type liveAsk struct {
	body []byte
	// the visitor's own, for an answer that is not the parts: written to only
	// where a guard is asked, and so nothing was sent yet
	to      http.ResponseWriter
	guarded bool
	header  http.Header

	once    sync.Once
	decided chan struct{}
	verdict liveVerdict
	events  chan liveEvent
	done    chan struct{}
	seen    []bool
	line    []byte
	broken  bool
	cookied bool
	paniced any
}

// said is the verdict as far as it is known
func (a *liveAsk) said() liveVerdict {
	select {
	case <-a.decided:
		return a.verdict
	default:
		return liveNothing
	}
}

type liveAskKey struct{}

func liveAskOf(r *http.Request) *liveAsk {
	a, _ := r.Context().Value(liveAskKey{}).(*liveAsk)
	return a
}

// put makes the request of a page the question for its parts
func (a *liveAsk) put(out *http.Request) {
	out.Method, out.ContentLength = http.MethodPost, int64(len(a.body))
	out.GetBody = func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(a.body)), nil }
	out.Body, _ = out.GetBody()
	out.Header.Set("Content-Type", "application/json")
	out.Header.Set(liveHeader, "1")
	out.Header.Del("Accept-Encoding")
	// it changes nothing, as the page's own GET: asked again where the
	// connection it was given had just been closed. Empty, it is not sent
	out.Header["Idempotency-Key"] = []string{}
}

func (a *liveAsk) decide(v liveVerdict) {
	a.once.Do(func() {
		a.verdict = v
		close(a.decided)
	})
}

func (a *liveAsk) Header() http.Header { return a.header }

func (a *liveAsk) WriteHeader(status int) {
	if status < 200 {
		return
	}
	select {
	case <-a.decided:
		return
	default:
	}
	switch said := a.header.Get(liveHeader); {
	case said == "1" && status == http.StatusOK:
		a.decide(liveLetIn)
	case said == "no":
		a.decide(liveNo)
	case said == "old":
		a.decide(liveOld)
	default:
		if a.guarded {
			// the answer to this visitor, as it is
			a.header.Del(liveHeader)
			h := a.to.Header()
			clear(h)
			for name, values := range a.header {
				h[name] = values
			}
			a.to.WriteHeader(status)
		}
		a.decide(liveOther)
	}
}

func (a *liveAsk) Write(p []byte) (int, error) {
	a.WriteHeader(http.StatusOK)
	switch a.verdict {
	case liveOther:
		if a.guarded {
			return a.to.Write(p)
		}
		return len(p), nil
	case liveLetIn:
		a.lines(p)
	}
	return len(p), nil
}

func (a *liveAsk) Flush() {
	if a.guarded && a.verdict == liveOther {
		http.NewResponseController(a.to).Flush()
	}
}

func (a *liveAsk) lines(p []byte) {
	for !a.broken {
		at := bytes.IndexByte(p, '\n')
		if at < 0 {
			a.line = append(a.line, p...)
			a.broken = len(a.line) > sharedPageCap
			return
		}
		line := append(a.line, p[:at]...)
		a.line, p = nil, p[at+1:]
		a.heard(line)
	}
}

func (a *liveAsk) heard(line []byte) {
	var said []json.RawMessage
	var kind, html string
	if json.Unmarshal(line, &said) != nil || len(said) == 0 || json.Unmarshal(said[0], &kind) != nil {
		a.broken = true
		return
	}
	e := liveEvent{part: -1, kind: kind}
	switch {
	case kind == "v" && len(said) == 1:
		return
	case kind == "z" && len(said) == 2:
		a.broken = true // nothing comes after it
		if json.Unmarshal(said[1], &html) != nil {
			return
		}
	case kind == "c" && len(said) == 2 && !a.cookied:
		a.cookied = true
		if json.Unmarshal(said[1], &html) != nil {
			a.broken = true
			return
		}
	case (kind == "p" && len(said) == 3) || ((kind == "x" || kind == "b") && len(said) == 2):
		if json.Unmarshal(said[1], &e.part) != nil || e.part < 0 || e.part >= len(a.seen) || a.seen[e.part] || (kind == "p" && json.Unmarshal(said[2], &html) != nil) {
			a.broken = true
			return
		}
		a.seen[e.part] = true
	default:
		a.broken = true
		return
	}
	e.html = html
	a.events <- e // there is room for each part once, the cookie and the end
}

// askLive asks, on a goroutine of its own, until ctx is over
func (i *isr) askLive(ctx context.Context, w http.ResponseWriter, r *http.Request, live *livePage, parts []livePart, nonce string, guarded bool) *liveAsk {
	asks := make([]json.RawMessage, len(parts))
	for n, p := range parts {
		asks[n] = p.Ask
	}
	body, _ := json.Marshal(map[string]any{"build": live.Build, "nonce": nonce, "parts": asks, "page": live.Page})
	a := &liveAsk{
		body: body, to: w, guarded: guarded, header: w.Header().Clone(),
		decided: make(chan struct{}), done: make(chan struct{}), events: make(chan liveEvent, len(parts)+2), seen: make([]bool, len(parts)),
	}
	if a.header == nil {
		a.header = http.Header{}
	}
	ctx = context.WithValue(ctx, liveAskKey{}, a)
	// the hop it would write in the visitor's trace belongs to one goroutine
	if t := traceOf(r); t != nil {
		ctx = withTrace(ctx, &traceContext{trace: t.trace, span: t.span, sampled: t.sampled, state: t.state}, nil)
	}
	asked := r.Clone(ctx)
	asked.Method, asked.Body, asked.ContentLength = http.MethodGet, http.NoBody, 0
	go func() {
		defer func() {
			a.paniced = recover()
			a.decide(liveNothing)
			close(a.events)
			close(a.done)
		}()
		i.parts(a, asked)
	}()
	return a
}

// --- the answer -------------------------------------------------------------

// a late part takes the place of its fallback: between the two comments that
// carry a word of this answer's. One whose markup would not end where the
// template does (staysIn) comes as a text, and is parsed on its own
const liveMove = `(function(k,x){var s=document.currentScript,t=s.previousSibling,p=t;if(x){t=document.createElement("template");t.innerHTML=JSON.parse(p.textContent)}var w=document.createTreeWalker(document,128),n;while((n=w.nextNode())&&n.data!==k);if(n){while(n.nextSibling&&n.nextSibling.data!=="/"+k)n.nextSibling.remove();n.replaceWith(t.content)}p.remove();s.remove()})`

// what the text of is not markup, to the end tag of the same name
var rawTexts = []string{"script", "style", "textarea", "title"}

// staysIn: whether html, written inside a <template>, leaves the parser where
// it found it. It knows the markup the renderer writes and answers no to all
// it does not: a comment or a quote left open, a </template> of nobody's, or
// an element whose text is read by rules of its own. React escapes what it is
// given; what can be anything is dangerouslySetInnerHTML.
func staysIn(html string) bool {
	low, templates, foreign := strings.ToLower(html), 0, false
	if len(low) != len(html) {
		return false
	}
	for at := 0; ; {
		next := strings.IndexByte(low[at:], '<')
		if next < 0 {
			return templates == 0
		}
		at += next + 1
		rest := low[at:]
		if after, ok := strings.CutPrefix(rest, "!--"); ok {
			end := strings.Index(after, "-->")
			if end < 0 || strings.HasPrefix(after, ">") || strings.HasPrefix(after, "->") || strings.Contains(after[:end], "--!>") {
				return false
			}
			at += 3 + end + 3
			continue
		}
		rest, closes := strings.CutPrefix(rest, "/")
		if rest == "" || rest[0] < 'a' || rest[0] > 'z' {
			if closes || rest != "" && (rest[0] == '!' || rest[0] == '?') {
				return false
			}
			continue // a "<" of a text
		}
		name := rest[:len(rest)-len(strings.TrimLeft(rest, "abcdefghijklmnopqrstuvwxyz0123456789-:"))]
		// (a name goes on to a space, a "/" or the end, whatever is in it)
		if after := rest[len(name):]; after == "" || strings.IndexByte(" \t\n\r\f/>", after[0]) < 0 {
			return false
		}
		end := tagEnd(rest)
		if end < 0 {
			return false
		}
		at = len(low) - len(rest) + end
		switch name {
		case "svg", "math":
			foreign = true
		case "template":
			if foreign {
				return false
			}
			if !closes {
				templates++
			} else if templates--; templates < 0 {
				return false
			}
		case "xmp", "iframe", "noembed", "noframes", "noscript", "plaintext":
			return false
		default:
			if closes || !slices.Contains(rawTexts, name) {
				break
			}
			text, _, ok := strings.Cut(low[at:], "</"+name+">")
			// (inside an <svg> it would be markup)
			if !ok || strings.Contains(text, "<") {
				return false
			}
			at += len(text) + len(name) + 3
		}
	}
}

// tagEnd is where the tag that s begins with ends, after its ">", or -1 for
// one not written as name="value": a quote opens a value there alone
func tagEnd(s string) int {
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case '>':
			return i + 1
		case '<', '`', '"', '\'':
			return -1
		case '=':
			if before := s[i-1]; !(isUnreserved(before) || before == ':' || before == '@') || i+1 == len(s) || s[i+1] != '"' && s[i+1] != '\'' {
				return -1
			}
			end := strings.IndexByte(s[i+2:], s[i+1])
			if end < 0 {
				return -1
			}
			i += end + 2
		}
	}
	return -1
}

// respondLive answers with the kept page and its parts. False when the page is
// to be drawn whole for this visitor, and nothing was written.
func (i *isr) respondLive(w http.ResponseWriter, r *http.Request, key string, policy *isrPolicy, entry *cachedPage, state string) bool {
	live := entry.live
	guarded := live.Guarded || policy.guarded
	fresh := ""
	if entry.nonce != "" {
		fresh = i.mint()
	}
	ctx, over := context.WithCancel(r.Context())
	defer over()
	budget := time.NewTimer(liveInPlace)
	defer budget.Stop()
	deadline := time.NewTimer(i.liveWait())
	defer deadline.Stop()
	parts := live.Parts
	if r.Method == http.MethodHead {
		parts = nil
	}
	var ask *liveAsk
	if len(parts) > 0 || guarded {
		ask = i.askLive(ctx, w, r, live, parts, fresh, guarded)
		defer func() {
			over()
			<-ask.done
		}()
	}
	if guarded {
		// not a byte of the copy, and not its status, before the guards let
		// this visitor in. Until then w is the ask's, which may answer on it
		<-ask.decided
	}
	h := w.Header()
	if guarded {
		switch ask.verdict {
		case liveLetIn:
			// (the parts were begun now)
			budget.Reset(liveInPlace)
		case liveNo:
			// one visitor's: a middleware that sends them elsewhere. The copy is
			// as good as it was for the others
			return false
		case liveOld:
			i.dropCopy(key, entry, 0)
			return false
		case liveOther:
			<-ask.done
			if ask.paniced != nil {
				panic(ask.paniced)
			}
			return true
		default:
			if r.Context().Err() == nil {
				h.Set("Retry-After", "1")
				http.Error(w, "the page could not be drawn: nobody said whether it may be shown", http.StatusServiceUnavailable)
			}
			return true
		}
	}
	for _, kv := range entry.headers {
		h[kv[0]] = append(h[kv[0]], kv[1])
	}
	if entry.nonce != "" {
		if csp := h.Get("Content-Security-Policy"); csp != "" {
			h.Set("Content-Security-Policy", strings.ReplaceAll(csp, entry.nonce, fresh))
		}
	}
	if guarded {
		if cookies := ask.header["Set-Cookie"]; len(cookies) > 0 {
			h["Set-Cookie"] = cookies
		}
		for _, name := range strings.Split(ask.header.Get(liveAddedHeader), ",") {
			// (how the bytes are written is this answer's own)
			switch name = http.CanonicalHeaderKey(name); name {
			case "", "Content-Length", "Content-Encoding", "Transfer-Encoding":
			default:
				if values := ask.header.Values(name); len(values) > 0 {
					h[name] = values
				}
			}
		}
	}
	// one visitor's, whatever else was said
	h.Set("Cache-Control", "private, no-store")
	h.Set(cacheStateHeader, state)
	keepTheme(h, r)
	varyAcceptEncoding(h)
	out := &liveOut{w: w, old: entry.nonce, fresh: fresh, gzip: pickEncoding(r.Header.Get("Accept-Encoding"), gzipAlone) == "gzip"}
	if out.gzip {
		h.Set("Content-Encoding", "gzip")
	}
	w.WriteHeader(entry.status)
	if r.Method == http.MethodHead {
		return true
	}
	liveCounts.pages.Add(1)

	if live.Lines != nil {
		i.liveLines(ctx, out, key, entry, ask, budget.C, deadline.C)
		return true
	}
	came := make([]*liveEvent, len(parts))
	var tail *liveEvent
	ended, cookie := false, ""
	take := func(e liveEvent, ok bool) int {
		switch {
		case !ok:
			ended = true
		case e.kind == "c":
			cookie = e.html
		case e.part < 0:
			tail = &e
		default:
			came[e.part] = &e
			if e.kind != "p" {
				liveCounts.failed.Add(1)
			}
			if e.kind == "b" {
				i.dropCopy(key, entry, renderFailureCool)
			}
			return e.part
		}
		return -1
	}
	out.begin()
	out.piece(live.pieces[0])
	out.flush()
	word, spent := "", false
	late := make([]bool, len(parts))
	for n := range parts {
		for came[n] == nil && !ended && !spent {
			select {
			case e, ok := <-ask.events:
				take(e, ok)
			default:
				out.flush()
				select {
				case e, ok := <-ask.events:
					take(e, ok)
				case <-budget.C:
					spent = true
				case <-ctx.Done():
					return true
				}
			}
		}
		switch e := came[n]; {
		case e != nil && e.kind == "p":
			liveCounts.inPlace.Add(1)
			out.made.WriteString(e.html)
		case e == nil && !ended:
			// late: its fallback, and where to put it
			if word == "" {
				word = "bl:" + mintNonce()[:16] + ":"
			}
			late[n] = true
			fmt.Fprintf(&out.made, "<!--%s%d-->", word, n)
			out.piece(live.pieces[2*n+1])
			fmt.Fprintf(&out.made, "<!--/%s%d-->", word, n)
		default:
			out.piece(live.pieces[2*n+1])
		}
		out.piece(live.pieces[2*n+2])
	}
	tag := "<script>"
	if fresh != "" {
		tag = `<script nonce="` + fresh + `">`
	}
	for {
		// the form it is for is on the page, or comes next: it does not wait for
		// the slowest part to be of use
		out.made.WriteString(cookie)
		cookie = ""
		if ended {
			break
		}
		out.flush()
		select {
		case e, ok := <-ask.events:
			if n := take(e, ok); n >= 0 && late[n] && e.kind == "p" {
				liveCounts.late.Add(1)
				if staysIn(e.html) {
					fmt.Fprintf(&out.made, `<template>%s</template>%s%s("%s%d")</script>`, e.html, tag, liveMove, word, n)
				} else {
					said, _ := json.Marshal(e.html) // (it writes < and > as escapes)
					fmt.Fprintf(&out.made, `<script type="application/json">%s</script>%s%s("%s%d",1)</script>`, said, tag, liveMove, word, n)
				}
			}
		case <-deadline.C:
			ended = true
		case <-ctx.Done():
			return true
		}
	}
	for n := range came {
		if came[n] == nil {
			liveCounts.failed.Add(1)
		}
	}
	if ask.said() == liveOld {
		i.dropCopy(key, entry, 0)
	}
	if tail != nil {
		out.made.WriteString(tail.html)
	} else {
		out.piece(live.pieces[len(live.pieces)-1])
	}
	out.end()
	return true
}

// liveLines is the rest of respondLive for the answer to a navigation
// (docs/design/navigation-format.md). What the page is drawn with leaves at
// once; the page waits for its parts as a document does, for the browser draws
// what comes together before it shows anything, and a late part is a line of its
// own. The last line counts them all, and only who sends them knows how many.
func (i *isr) liveLines(ctx context.Context, out *liveOut, key string, entry *cachedPage, ask *liveAsk, budget, deadline <-chan time.Time) {
	live := entry.live
	came, count, left := make([]bool, len(live.Parts)), live.Lines.Count, len(live.Parts)
	// why the browser is to load the document instead: what the copy waits for
	// cannot be drawn apart from it, or is of another build
	instead, ended, sent := "", false, false
	var ready strings.Builder
	line := func(kind string, more ...any) {
		said, _ := json.Marshal(append([]any{kind, live.Lines.Token}, more...))
		ready.Write(append(said, '\n'))
		count++
	}
	take := func(e liveEvent, ok bool) {
		switch {
		case !ok:
			ended = true
		case e.part < 0:
		case e.kind == "b":
			came[e.part] = true
			liveCounts.failed.Add(1)
			i.dropCopy(key, entry, renderFailureCool)
			instead = "error"
		case e.kind == "p" && strings.HasSuffix(e.html, "\n"):
			came[e.part] = true
			left--
			if sent {
				liveCounts.late.Add(1)
			} else {
				liveCounts.inPlace.Add(1)
			}
			ready.WriteString(e.html)
			count += strings.Count(e.html, "\n")
		default:
			came[e.part] = true
			left--
			liveCounts.failed.Add(1)
			line("x", live.Parts[e.part].Number, "")
		}
	}
	out.begin()
	out.piece(live.pieces[0])
	out.flush()
	for spent := false; left > 0 && !ended && !spent && instead == ""; {
		select {
		case e, ok := <-ask.events:
			take(e, ok)
		case <-budget:
			spent = true
		case <-ctx.Done():
			return
		}
	}
	for instead == "" {
		if !sent {
			for _, p := range live.pieces[1:] {
				out.piece(p)
			}
			sent = true
		}
		out.made.WriteString(ready.String())
		ready.Reset()
		if left == 0 || ended {
			break
		}
		out.flush()
		select {
		case e, ok := <-ask.events:
			take(e, ok)
		case <-deadline:
			ended = true
		case <-ctx.Done():
			return
		}
	}
	if ask.said() == liveOld {
		i.dropCopy(key, entry, 0)
		instead = "build"
	}
	ready.Reset()
	if instead != "" {
		line("load", instead)
	} else {
		for n, one := range came {
			if !one {
				liveCounts.failed.Add(1)
				line("x", live.Parts[n].Number, "")
			}
		}
		line("z", count)
	}
	out.made.WriteString(ready.String())
	out.end()
}

func (i *isr) liveWait() time.Duration {
	if i.partsWait > 0 {
		return i.partsWait
	}
	return 30 * time.Second
}

// dropCopy forgets a copy that is still the one kept; with a cool, its page is
// not kept again before it has passed
func (i *isr) dropCopy(key string, entry *cachedPage, cool time.Duration) {
	i.mu.Lock()
	if i.cache.holds(key, entry) {
		i.cache.remove(key, true)
		if cool > 0 {
			i.refused[key] = isrRefusal{at: i.now(), tags: entry.tags, cool: cool}
			i.trimRefused()
		}
	}
	i.mu.Unlock()
	i.drain()
}

package borgo

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"math"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Tracing, as W3C Trace Context writes it. Every request on the public port
// is part of a trace: the one a proxy this server believes names in
// `traceparent`, or a new one. The front is a span of it; the hop to the
// render service is another, whose id the render service passes on to the
// api calls its loaders and actions make; each of those is a span on the
// internal listener. The trace id is in the access log, in Log(r), and in
// TraceID(r); Traceparent(r) is the header for a call the app makes itself.
//
// Nothing leaves the process unless BORGO_OTEL_ENDPOINT names an OTLP/HTTP
// collector (otel.go). A traceparent from a client that is not a trusted
// proxy is not believed, as its X-Request-Id is not: a caller who chooses
// the trace id can join another request's trace.

const (
	traceparentHeader = "Traceparent"
	tracestateHeader  = "Tracestate"
)

// traceContext is this hop of a trace: the trace, the span this process
// made for the request, the span it came from (zero for the first), and
// whether it is recorded
type traceContext struct {
	trace   [16]byte
	span    [8]byte
	parent  [8]byte
	sampled bool
	// tracestate as it came, when believed: passed on, never read
	state string
	// the hop to the render service, when the request took one: its span
	// and when it began. Written by the proxy's Rewrite and read by its
	// ModifyResponse, on the request's own goroutine
	hop      [8]byte
	hopStart time.Time
}

// toRender is the trace a request carries to the render service: a span of
// its own for the hop, which the render service names as the parent of the
// api calls it makes. Its time is counted for Server-Timing when the
// request keeps one
func (t *traceContext) toRender(out http.Header, timing *requestTiming) {
	t.hop, t.hopStart = randomSpan(), time.Now()
	out.Set(traceparentHeader, t.header(t.hop))
	if t.state != "" {
		out.Set(tracestateHeader, t.state)
	} else {
		out.Del(tracestateHeader)
	}
	if timing != nil {
		renderCalls.Store(t.hop, new(atomic.Int64))
	}
}

// rendered is the render service's answer arriving: the hop's span, and its
// time and its api calls' for Server-Timing
func (t *traceContext) rendered(status int, timing *requestTiming) {
	if t.hop == [8]byte{} {
		return
	}
	took := time.Since(t.hopStart)
	if timing != nil {
		timing.render.Store(int64(took))
		if total, ok := renderCalls.LoadAndDelete(t.hop); ok {
			timing.api.Store(total.(*atomic.Int64).Load())
		}
		timing.rendered.Store(true)
	}
	if t.sampled && activeExporter() != nil {
		recordSpan(t, spanRecord{trace: t.trace, span: t.hop, parent: t.span, name: "render", kind: spanClient,
			start: t.hopStart, end: t.hopStart.Add(took), attrs: []spanAttr{intAttr("http.response.status_code", int64(status))}, failed: status >= 500})
	}
}

// hopDone forgets the hop's count, whether or not the render service answered
func (t *traceContext) hopDone() {
	if t != nil && t.hop != [8]byte{} {
		renderCalls.Delete(t.hop)
	}
}

type traceKey struct{}

func traceOf(r *http.Request) *traceContext {
	t, _ := r.Context().Value(traceKey{}).(*traceContext)
	return t
}

// TraceID is the W3C trace id of the request: 32 lower-case hex digits, the
// `trace_id` of the access log and of Log(r). Empty for a request borgo did
// not receive itself - a handler called from a test.
func TraceID(r *http.Request) string {
	if t := traceOf(r); t != nil {
		return hex.EncodeToString(t.trace[:])
	}
	return ""
}

// Traceparent is the traceparent header for a call this request makes to
// another service, so that the call is a child of the request in its
// trace: `00-<trace id>-<span id>-<flags>`. Empty when the request has no
// trace. The request's own Traceparent and Tracestate headers already say
// the same, so a client that copies them passes the trace on as well.
//
//	req.Header.Set("traceparent", borgo.Traceparent(r))
func Traceparent(r *http.Request) string {
	if t := traceOf(r); t != nil {
		return t.header(t.span)
	}
	return ""
}

func (t *traceContext) header(span [8]byte) string {
	b := make([]byte, 0, 55)
	b = append(b, "00-"...)
	b = hex.AppendEncode(b, t.trace[:])
	b = append(b, '-')
	b = hex.AppendEncode(b, span[:])
	if t.sampled {
		return string(append(b, "-01"...))
	}
	return string(append(b, "-00"...))
}

func lowerHex(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

// parseTraceparent reads a traceparent by the W3C rules: version 00 exactly
// as long as it is, a later version by its first four fields, ff never; a
// trace id and a parent id that are not all zeros
func parseTraceparent(v string) (trace [16]byte, parent [8]byte, flags byte, ok bool) {
	v = strings.TrimSpace(v)
	if len(v) < 55 || v[2] != '-' || v[35] != '-' || v[52] != '-' {
		return trace, parent, 0, false
	}
	version := v[:2]
	if !lowerHex(version) || version == "ff" {
		return trace, parent, 0, false
	}
	if version == "00" && len(v) != 55 {
		return trace, parent, 0, false
	}
	if len(v) > 55 && v[55] != '-' {
		return trace, parent, 0, false
	}
	if !lowerHex(v[3:35]) || !lowerHex(v[36:52]) || !lowerHex(v[53:55]) {
		return trace, parent, 0, false
	}
	hex.Decode(trace[:], []byte(v[3:35]))
	hex.Decode(parent[:], []byte(v[36:52]))
	var f [1]byte
	hex.Decode(f[:], []byte(v[53:55]))
	if trace == [16]byte{} || parent == [8]byte{} {
		return trace, parent, 0, false
	}
	return trace, parent, f[0], true
}

// validTracestate: at most 32 members of key=value in the characters the
// W3C grammar allows, 512 bytes in all. Anything else is dropped whole,
// which the standard allows, rather than mended
func validTracestate(v string) bool {
	if v == "" || len(v) > 512 {
		return false
	}
	members := strings.Split(v, ",")
	if len(members) > 32 {
		return false
	}
	for _, m := range members {
		m = strings.Trim(m, " \t")
		if m == "" {
			continue
		}
		key, value, found := strings.Cut(m, "=")
		if !found || key == "" || len(key) > 256 || value == "" || len(value) > 256 {
			return false
		}
		for i := 0; i < len(key); i++ {
			c := key[i]
			if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '_' || c == '-' || c == '*' || c == '/' || c == '@') {
				return false
			}
		}
		for i := 0; i < len(value); i++ {
			c := value[i]
			if c < 0x20 || c > 0x7e || c == ',' || c == '=' {
				return false
			}
		}
		if value[len(value)-1] == ' ' {
			return false
		}
	}
	return true
}

func randomSpan() (span [8]byte) {
	for span == [8]byte{} {
		if _, err := rand.Read(span[:]); err != nil {
			binaryTime(span[:])
		}
	}
	return span
}

func randomTrace() (trace [16]byte) {
	for trace == [16]byte{} {
		if _, err := rand.Read(trace[:]); err != nil {
			binaryTime(trace[:8])
			binaryTime(trace[8:])
		}
	}
	return trace
}

// the kernel's generator failing is not a reason to fail a request
func binaryTime(b []byte) {
	n := uint64(time.Now().UnixNano())
	for i := range b {
		b[i] = byte(n >> (8 * (i % 8)))
	}
}

// startTrace decides the request's trace and writes it on the request's
// headers as this hop's, so a handler that copies them, and the render
// service, carry it on. A client's own traceparent, from a peer that is not
// believed, is replaced; its tracestate is dropped with it.
func startTrace(r *http.Request, trusted []*net.IPNet, sample func() bool) *traceContext {
	t := &traceContext{span: randomSpan()}
	believed := false
	// a mirror is believed by its key, not by an address: acceptMirrors has
	// put the visitor's in RemoteAddr, and the traceparent is the mirror's
	// own - it replaced the visitor's as this front would have
	if fromMirror(r) != nil || peerTrusted(r.RemoteAddr, trusted) {
		if trace, parent, flags, ok := parseTraceparent(r.Header.Get(traceparentHeader)); ok {
			t.trace, t.parent, t.sampled, believed = trace, parent, flags&1 == 1, true
			if state := strings.Join(r.Header.Values(tracestateHeader), ","); validTracestate(state) {
				t.state = state
			}
		}
	}
	if !believed {
		t.trace = randomTrace()
		t.sampled = sample != nil && sample()
	}
	r.Header.Set(traceparentHeader, t.header(t.span))
	if t.state != "" {
		r.Header.Set(tracestateHeader, t.state)
	} else {
		r.Header.Del(tracestateHeader)
	}
	return t
}

// ---------------------------------------------------------------------------
// Server-Timing: how long each part of an answer took, for the browser's
// devtools. On under borgo dev, off in production unless
// BORGO_SERVER_TIMING=1; BORGO_SERVER_TIMING=0 turns it off in dev too.

func serverTimingEnabled(dev bool) (bool, error) {
	if os.Getenv("BORGO_SERVER_TIMING") == "" {
		return dev, nil
	}
	return boolEnv("BORGO_SERVER_TIMING")
}

// requestTiming is what a request's Server-Timing is made of, written by
// the parts as they finish and read when the header goes out
type requestTiming struct {
	started time.Time
	// set by the proxy when the render service answered: how long the hop
	// took to its headers, and the api calls its loaders made meanwhile
	render, api atomic.Int64 // nanoseconds, 0 for none
	rendered    atomic.Bool
	// an api route on this port: when the handler was called
	apiStarted atomic.Int64 // unix nanoseconds
}

type timingKey struct{}

func timingOf(r *http.Request) *requestTiming {
	t, _ := r.Context().Value(timingKey{}).(*requestTiming)
	return t
}

func ms(d time.Duration) string {
	return strconv.FormatFloat(float64(d.Microseconds())/1000, 'f', -1, 64)
}

// header is the Server-Timing value: front, then render or api, then the
// cache's state, as far as each applies
func (t *requestTiming) header(h http.Header) string {
	now := time.Now()
	parts := []string{"front;dur=" + ms(now.Sub(t.started))}
	if t.rendered.Load() {
		parts = append(parts, "render;dur="+ms(time.Duration(t.render.Load())))
		if api := t.api.Load(); api > 0 {
			parts = append(parts, "api;dur="+ms(time.Duration(api)))
		}
	} else if at := t.apiStarted.Load(); at != 0 {
		parts = append(parts, "api;dur="+ms(now.Sub(time.Unix(0, at))))
	}
	if state := h.Get(cacheStateHeader); state != "" && validTimingToken(state) {
		parts = append(parts, `cache;desc="`+state+`"`)
	}
	return strings.Join(parts, ", ")
}

func validTimingToken(s string) bool {
	if len(s) > 32 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
			return false
		}
	}
	return true
}

// renderCalls is the api time of a render in progress, by the span id of
// its hop: the internal listener adds to an entry the front made, and the
// front takes it when the render service answers. Only ids the front put
// here are counted, so a caller on the internal listener cannot grow it
var renderCalls sync.Map // [8]byte -> *atomic.Int64

// countRenderCall adds an api call's time to the render it was made for
func countRenderCall(r *http.Request, took time.Duration) {
	t := traceOf(r)
	if t == nil || t.parent == [8]byte{} {
		return
	}
	if total, ok := renderCalls.Load(t.parent); ok {
		total.(*atomic.Int64).Add(int64(took))
	}
}

// ---------------------------------------------------------------------------
// sampling

// newSampler is the ratio of new traces recorded: BORGO_OTEL_SAMPLE, 1 when
// unset. A trace a believed proxy began keeps the decision it carries
func newSampler(ratio float64) func() bool {
	switch {
	case ratio <= 0:
		return func() bool { return false }
	case ratio >= 1:
		return func() bool { return true }
	}
	limit := uint64(ratio * math.MaxUint64)
	return func() bool {
		var b [8]byte
		rand.Read(b[:])
		var n uint64
		for _, c := range b {
			n = n<<8 | uint64(c)
		}
		return n < limit
	}
}

func sampleRatio() (float64, error) {
	v := os.Getenv("BORGO_OTEL_SAMPLE")
	if v == "" {
		return 1, nil
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil || f < 0 || f > 1 || math.IsNaN(f) {
		return 0, fmt.Errorf("borgo: BORGO_OTEL_SAMPLE: invalid value %q (want a ratio from 0 to 1)", v)
	}
	return f, nil
}

// withTrace puts the trace and the timing on the request's context
func withTrace(ctx context.Context, t *traceContext, timing *requestTiming) context.Context {
	ctx = context.WithValue(ctx, traceKey{}, t)
	if timing != nil {
		ctx = context.WithValue(ctx, timingKey{}, timing)
	}
	return ctx
}

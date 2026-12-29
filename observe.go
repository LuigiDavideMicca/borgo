package borgo

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

// What an operator needs to follow one request through a system: a name for
// it, a line when it ends, and logs a machine can read.
//
// Every request on the public port has an id. It is on the response as
// X-Request-Id, on the request the handler and the render service see, and
// in RequestID(r) and Log(r). A proxy this server believes may name the
// request itself - the id then is the one the proxy's own log carries; from
// anybody else an inbound X-Request-Id is replaced, since a caller who can
// choose the id can write another request's name into the log.
//
// BORGO_ACCESS_LOG=1 writes one record per request when it ends.
// BORGO_LOG_FORMAT=json makes every line borgo and the app log - through
// log, slog or Log(r) - a json object on stderr.

const requestIDHeader = "X-Request-Id"

type requestIDKey struct{}

// RequestID is the id of the request: the one in the X-Request-Id response
// header and in the access log. Empty for a request that did not come
// through borgo's public port - a handler called from a test, for one.
func RequestID(r *http.Request) string {
	id, _ := r.Context().Value(requestIDKey{}).(string)
	return id
}

// Log is the default slog logger with the request's id, and its trace id,
// on every record it writes, so what a handler logs can be found from the access log's line and
// from the header a client quotes back.
//
//	borgo.Log(r).Error("charge failed", "order", id, "err", err)
func Log(r *http.Request) *slog.Logger {
	return LogContext(r.Context())
}

// LogContext is Log for code that holds a context and no request: a
// goroutine a handler started, a job, a sweep, the listening end of a bus.
// The records carry the request id and the trace id the context came with,
// the same fields under the same names Log(r) writes, so a line written
// after the handler returned is found from the access log's line all the
// same; a context no request made - context.Background(), a job's own -
// carries neither, and the logger is slog.Default() as it is. nil is taken
// as a context with nothing in it.
//
// A goroutine that outlives the handler is better handed
// context.WithoutCancel(r.Context()): the ids are kept, and the request's
// end does not cancel the work.
//
//	go func(ctx context.Context) {
//		if err := notify(ctx, order); err != nil {
//			borgo.LogContext(ctx).Error("notify failed", "order", order, "err", err)
//		}
//	}(context.WithoutCancel(r.Context()))
func LogContext(ctx context.Context) *slog.Logger {
	if ctx == nil {
		return slog.Default()
	}
	id, _ := ctx.Value(requestIDKey{}).(string)
	trace := ""
	if t, _ := ctx.Value(traceKey{}).(*traceContext); t != nil {
		trace = hex.EncodeToString(t.trace[:])
	}
	switch {
	case id != "" && trace != "":
		return slog.Default().With("request_id", id, "trace_id", trace)
	case id != "":
		return slog.Default().With("request_id", id)
	case trace != "":
		return slog.Default().With("trace_id", trace)
	}
	return slog.Default()
}

// validRequestID keeps what is believed from a proxy to something a log line
// and a header can carry: letters, digits and the four marks ids are made of
func validRequestID(id string) bool {
	if id == "" || len(id) > 128 {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == '-', c == '_', c == '.', c == ':':
		default:
			return false
		}
	}
	return true
}

func newRequestID() string {
	var b [12]byte
	if _, err := rand.Read(b[:]); err != nil {
		// the kernel's generator failing is not a reason to fail a request
		return strconv.FormatInt(time.Now().UnixNano(), 36)
	}
	return hex.EncodeToString(b[:])
}

// identify gives the request its id, before anything else reads it
func identify(w http.ResponseWriter, r *http.Request, trusted []*net.IPNet) *http.Request {
	return r.WithContext(context.WithValue(r.Context(), requestIDKey{}, nameRequest(w, r, trusted)))
}

// nameRequest decides the id and writes it on both headers; the caller puts
// it in the request's context, with whatever else it has to put there
func nameRequest(w http.ResponseWriter, r *http.Request, trusted []*net.IPNet) string {
	id := r.Header.Get(requestIDHeader)
	if !validRequestID(id) || !peerTrusted(r.RemoteAddr, trusted) {
		id = newRequestID()
	}
	// on the request too: the render service and a proxied api call carry
	// it on, and a handler that reads the header finds the same one
	r.Header.Set(requestIDHeader, id)
	w.Header().Set(requestIDHeader, id)
	return id
}

// boolEnv reads a switch with the ParseBool grammar, unset meaning off
func boolEnv(name string) (bool, error) {
	v := os.Getenv(name)
	if v == "" {
		return false, nil
	}
	on, err := strconv.ParseBool(v)
	if err != nil {
		return false, fmt.Errorf(`borgo: %s: invalid value %q (want "1"/"true" or "0"/"false"; unset means off)`, name, v)
	}
	return on, nil
}

func accessLogEnabled() (bool, error) { return boolEnv("BORGO_ACCESS_LOG") }

// logFormat reads BORGO_LOG_FORMAT: "text", the default, leaves logging as
// the app set it up; "json" is one object per line.
func logFormat() (string, error) {
	switch v := os.Getenv("BORGO_LOG_FORMAT"); v {
	case "", "text":
		return "text", nil
	case "json":
		return "json", nil
	default:
		return "", fmt.Errorf(`borgo: BORGO_LOG_FORMAT: invalid value %q (want "json" or "text"; unset means text)`, v)
	}
}

// applyLogFormat is called once, by Serve. slog.SetDefault also takes the
// standard log package with it, so every log.Printf of borgo's and of the
// app's comes out through the same handler.
func applyLogFormat() error {
	format, err := logFormat()
	if err != nil {
		return err
	}
	if format == "json" {
		slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stderr, nil)))
	}
	return nil
}

// What the access log says a request was. The names are the log's API:
// renamed, a dashboard that counts them reads zero without an error.
const (
	kindDocument  = "document"
	kindProps     = "props"
	kindPrefetch  = "prefetch"
	kindView      = "view"
	kindAction    = "action"
	kindAPI       = "api"
	kindWebSocket = "websocket"
	kindAsset     = "asset"
	kindRedirect  = "redirect"
	kindMonitor   = "monitor"
	// a report of the vitals script, POST /_vitals (vitals.go)
	kindVitals = "vitals"
	kindOther  = "other"
	// answered by a mirror from its store, fresh or stale (mirror.go)
	kindMirror = "mirror"
)

// pageKind is what a request for a page's address was, by its shape alone:
// decided before the app's middleware, so a refusal of it keeps the kind
func pageKind(r *http.Request) string {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return kindAction
	}
	// the first value, decoded, as the render service reads it. A query with
	// neither the name nor an escape it could be hidden in is not parsed
	asked := ""
	if q := r.URL.RawQuery; strings.Contains(q, "__borgo") || strings.Contains(q, "%") {
		asked = r.URL.Query().Get("__borgo")
	}
	switch asked {
	case "props":
		if r.Header.Get(prefetchHeader) == "1" {
			return kindPrefetch
		}
		return kindProps
	case "view":
		return kindView
	case navigationDoor:
		// the data of a navigation, as the props are
		if navigationOn.Load() {
			if r.Header.Get(prefetchHeader) == "1" {
				return kindPrefetch
			}
			return kindProps
		}
	}
	if speculative(r.Header) {
		return kindPrefetch
	}
	return kindDocument
}

// viewNote is the client runtime saying it put a page on screen: GET
// /page?__borgo=view, answered by the front without a render
func viewNote(r *http.Request) bool {
	return pageKind(r) == kindView
}

// prefetchHeader is how the client runtime marks the props it asks for on
// hover, focus or touch, before anybody has clicked
const prefetchHeader = "X-Borgo-Prefetch"

// speculative: a document the browser fetched ahead of a navigation that
// may not happen, by <link rel="prefetch"> or speculation rules
func speculative(h http.Header) bool {
	for _, value := range h.Values("Sec-Purpose") {
		for _, item := range strings.Split(value, ",") {
			token, _, _ := strings.Cut(item, ";")
			if strings.TrimSpace(token) == "prefetch" {
				return true
			}
		}
	}
	return false
}

func (l *routeLabel) loggedKind() string {
	if l.kind == "" {
		return kindOther
	}
	return l.kind
}

// accessRecord is what the access log says of one request. Never the query,
// and the path as the routes name it (access_path.go): a token in either is
// not something to keep in a log.
func accessRecord(r *http.Request, label *routeLabel, names *pathNames, status int, bytes int64, elapsed time.Duration, country bool) {
	// room for the five that are not always there
	attrs := append(make([]slog.Attr, 0, 16),
		slog.String("request_id", RequestID(r)),
		slog.String("trace_id", TraceID(r)),
		slog.String("method", r.Method),
		slog.String("path", loggedPath(r.URL.Path, label, names)),
		slog.String("route", label.pattern),
		slog.String("kind", label.loggedKind()),
		slog.Int("status", status),
		slog.Int64("bytes", bytes),
		slog.Float64("duration_ms", float64(elapsed.Microseconds())/1000),
		slog.String("client", ClientIP(r)),
	)
	if country {
		attrs = append(attrs, slog.String("country", Country(r)))
	}
	if label.site != "" {
		name := "site"
		if label.ofTenant {
			name = "tenant"
		}
		attrs = append(attrs, slog.String(name, label.site))
	}
	if label.mirror != "" {
		attrs = append(attrs, slog.String("mirror", label.mirror))
	}
	// on the origin: the mirror the request came through, by its name
	if m := fromMirror(r); m != nil && m.name != "" {
		attrs = append(attrs, slog.String("via_mirror", m.name))
	}
	if label.redirect != "" {
		attrs = append(attrs, slog.String("redirect", label.redirect))
	}
	if r.TLS != nil {
		// the front answered https itself: which of its two protocols
		attrs = append(attrs, slog.String("proto", protoLabel(r)))
	}
	if label.hijacked {
		// the handler took the connection: the status is what it became, the
		// bytes and the time are of the request, not of what followed
		attrs = append(attrs, slog.Bool("hijacked", true))
	}
	slog.LogAttrs(r.Context(), slog.LevelInfo, "request", attrs...)
}

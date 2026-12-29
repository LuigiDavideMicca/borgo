package borgo

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// API routes written in TypeScript (docs/design/typescript-routes.md). One is
// a route of the same mux as Go's, so whatever stands in front of a Go
// handler stands in front of it: this file is the handler, which asks the
// render service for the answer. It holds the session, the size and the depth
// of the body, and how many of them run at once.

// TypeScriptRoute is one route of api/*.ts, as api/borgo.gen.go mounts it. An
// app does not write one.
type TypeScriptRoute struct {
	// the declaration, guards and all: the render service has a route of this
	// very line or it runs nothing, so a front built before a guard was
	// written is not a way around it
	Declared string
	// answers 401 to a request without a session
	Session bool
	// the largest body, in bytes; 0 for a route that takes none
	MaxBody int64

	wildcards []string
}

const (
	typeScriptPath = "/__borgo/route"
	// on an answer that is the route's, and on no other of the render service
	typeScriptHeader = "X-Borgo-Route"
	// its value where a permission could not be decided: to ask again is worth it
	typeScriptLater = "later"
	// how deep a body may nest: a shape is a few levels, and what is under it
	// is dropped unread, after JSON.parse has gone down to it
	typeScriptDepth = 64
	// how many objects a body may hold, wherever they are in it and whatever its
	// size: a row costs the render service each field of its shape, sent or not,
	// so what a list may hold is no bound where lists nest. 10,000 rows of 50
	// texts are some 10 ms of the process that renders the pages, of 50 lists
	// 30, and the 350,000 rows that fit in 1 MiB were 360 (packages/borgo/src/route.ts has the same number)
	typeScriptObjects = 10_000
	// the largest answer, held whole so that a client that reads slowly holds
	// memory here and no place there
	typeScriptAnswer = 32 << 20
)

// typeScriptLane is the way to the render service for these routes: places of
// their own, half as many as pages have, so that however slow a handler is
// every place of a page is still a page's
type typeScriptLane struct {
	gate   *renderGate
	share  *clientCap
	client *http.Client
	url    string
	key    string
	log    sparseLog
	// the calls that are being answered, for a reload to wait for
	inside atomic.Int64
}

var (
	// their patterns, for the counters' label; an app with none has no lane
	typeScriptRoutes sync.Map
	// the front's; nil where there is no render service, and the routes answer 503
	typeScript atomic.Pointer[typeScriptLane]
)

func isTypeScript(pattern string) bool {
	_, ok := typeScriptRoutes.Load(pattern)
	return ok
}

func hasTypeScript() bool {
	found := false
	typeScriptRoutes.Range(func(_, _ any) bool { found = true; return false })
	return found
}

// typeScriptPlaces is how many run at once, of a front that renders so many
// pages at once; 0, as there, for no limit
func typeScriptPlaces(renders int) int { return (renders + 1) / 2 }

func newTypeScriptLane(renderer *url.URL, key string, transport http.RoundTripper, places int, wait, timeout time.Duration) *typeScriptLane {
	gate := newRenderGate(places, wait)
	return &typeScriptLane{
		gate: gate, share: renderShare(gate), url: renderer.String() + typeScriptPath, key: key, log: sparseLog{every: time.Second},
		client: &http.Client{Transport: headLimited{transport}, Timeout: timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	}
}

// exportTypeScript is the lane of borgo export's api, which is no front: to
// the render service of that export, on this machine
func exportTypeScript(render string) error {
	key, err := internalKey()
	if err != nil {
		return err
	}
	u, err := url.Parse(render)
	if err != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" {
		return errors.New("borgo: BORGO_EXPORT_RENDER is written by borgo export: unset it")
	}
	typeScript.Store(newTypeScriptLane(u, key, &http.Transport{}, 0, renderQueueWait, defaultRenderTimeout))
	return nil
}

// TypeScript is the handler of a route written in api/*.ts, for
// api/borgo.gen.go
func TypeScript(route TypeScriptRoute) http.HandlerFunc {
	pattern := strings.Join(strings.Fields(route.Declared)[:2], " ")
	typeScriptRoutes.Store(pattern, true)
	route.wildcards = wildcardNames(pattern)
	return func(w http.ResponseWriter, r *http.Request) {
		// a handler of TypeScript's says nothing of caches, so this does. To a
		// fill it would say that the answer is one visitor's, and that is said
		// by what was read
		if !IsFill(r) {
			w.Header().Set("Cache-Control", "no-store")
		}
		session, signedIn := sessionUnread(r)
		if route.Session {
			noteRead(r.Context(), "session")
		}
		if route.Session && !signedIn {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthenticated"})
			return
		}
		body, err := route.body(r)
		if err != nil {
			BindError(w, err)
			return
		}
		lane := enterLane(r)
		if lane != nil {
			defer lane.inside.Add(-1)
		}
		if b := frontBridge.Load(); lane == nil || b != nil && b.apart() {
			typeScriptDown(w)
			return
		}
		lane.serve(w, r, route, session, body)
	}
}

// body is the request's, whole and within bounds, before the render service
// has seen a byte of it
func (route TypeScriptRoute) body(r *http.Request) ([]byte, error) {
	if route.MaxBody == 0 {
		// what was stated is not waited for; a chunked body states nothing, and is read
		if r.ContentLength > 0 {
			return nil, errors.New("this route takes no body")
		}
		if n, _ := io.ReadFull(r.Body, make([]byte, 1)); n > 0 {
			return nil, errors.New("this route takes no body")
		}
		return nil, nil
	}
	// required, as Bind has it (decodeBody): what a form of another site can
	// send is not this
	if ct, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || ct != "application/json" {
		return nil, errContentType
	}
	body, err := io.ReadAll(http.MaxBytesReader(nil, r.Body, route.MaxBody))
	if err != nil {
		return nil, err
	}
	return body, pastBounds(body)
}

// pastBounds counts the brackets that are open at once outside of any text,
// and the objects: each {, and each null of a list, which is a row with
// nothing in it to a list of objects
func pastBounds(body []byte) error {
	depth, objects, text := 0, 0, false
	before := byte(0) // the last byte that is no space
	for i := 0; i < len(body); i++ {
		c := body[i]
		if !text && (c == '{' || c == 'n' && (before == '[' || before == ',')) {
			if objects++; objects > typeScriptObjects {
				return fmt.Errorf("the body holds more than %d objects", typeScriptObjects)
			}
		}
		if c > ' ' {
			before = c
		}
		switch {
		case text && c == '\\':
			i++
		case c == '"':
			text = !text
		case text:
		case c == '[' || c == '{':
			if depth++; depth > typeScriptDepth {
				return fmt.Errorf("the body nests more than %d levels", typeScriptDepth)
			}
		case c == ']' || c == '}':
			depth--
		}
	}
	return nil
}

func (l *typeScriptLane) serve(w http.ResponseWriter, r *http.Request, route TypeScriptRoute, session []byte, body []byte) {
	if l.share != nil {
		release, ok := l.share.takeWithin(r, l.gate.wait)
		if !ok {
			typeScriptBusy(w, r)
			return
		}
		defer release()
	}
	if !l.gate.enter(r.Context().Done()) {
		typeScriptBusy(w, r)
		return
	}
	var later bool
	status, answer, err := func() (int, []byte, error) {
		// before the answer is written: the place is the render service's time, not the client's
		defer l.gate.leave()
		return l.ask(r, route, session, body, &later)
	}()
	var ne net.Error
	switch {
	case err == nil:
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Content-Length", strconv.Itoa(len(answer)))
		if later {
			w.Header().Set("Retry-After", "1")
		}
		w.WriteHeader(status)
		w.Write(answer)
	case r.Context().Err() != nil:
		w.WriteHeader(statusClientClosed)
	default:
		late := errors.As(err, &ne) && ne.Timeout()
		if late {
			// net/http has more than one way to put it
			err = fmt.Errorf("it took longer than %s", l.client.Timeout)
		}
		if unreached := (*net.OpError)(nil); exportAnswers.Load() && errors.As(err, &unreached) && unreached.Op == "dial" {
			// an export starts it once it knows its pages
			err = fmt.Errorf("prerenderPaths names the pages of an export before what answers these routes is up: call a route of Go there, or read what this one reads (%w)", err)
		}
		l.log.say(fmt.Sprintf("borgo: %s %s, a route of TypeScript, was not answered: %v", r.Method, logText(r.URL.Path, logPathMax), err), func(line string) { log.Print(line) })
		if late {
			writeJSON(w, http.StatusGatewayTimeout, map[string]string{"error": "the route took too long to answer"})
			return
		}
		typeScriptDown(w)
	}
}

// ask is the call: the address says which route, the headers what this process
// has verified - never a header of the client's - and the body, in its first
// line, the path and its wildcards, whose length a head has no room for; the
// rest of it is the client's bytes
func (l *typeScriptLane) ask(r *http.Request, route TypeScriptRoute, session []byte, body []byte, later *bool) (int, []byte, error) {
	named, answered := openTenant(r)
	defer answered()
	asking, done := openRoute(r)
	defer done()
	params := map[string]string{}
	for _, m := range route.wildcards {
		params[m] = r.PathValue(m)
	}
	first, err := json.Marshal(map[string]any{"at": r.URL.EscapedPath(), "params": params})
	if err != nil {
		return 0, nil, err
	}
	sent := slices.Concat(first, []byte{'\n'}, body)
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, l.url+"?route="+url.QueryEscape(route.Declared), bytes.NewReader(sent))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set(internalKeyHeader, l.key)
	req.Header.Set("Content-Type", "application/json")
	stateTenant(named.Context(), req.Header)
	if asking != "" {
		req.Header.Set(pageHeader, asking)
	}
	if exportAnswers.Load() {
		// of a page that is written to a file: there is nobody to ask about
		req.Header.Set(strictRenderHeader, "1")
	}
	filling := IsFill(r)
	if filling {
		req.Header.Set(fillHeader, "1")
	}
	if session != nil {
		req.Header.Set(sessionHeader, base64.RawURLEncoding.EncodeToString(session))
	}
	trace := traceOf(r)
	if trace != nil {
		trace.toRender(req.Header, timingOf(r))
		defer trace.hopDone()
	}
	res, err := l.client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	if trace != nil {
		trace.rendered(res.StatusCode, timingOf(r))
	}
	if res.Header.Get(typeScriptHeader) == "" {
		if res.StatusCode == http.StatusNotFound {
			return 0, nil, fmt.Errorf("the render service has no route %q: it is of another build than this api [BORGO_E3141]", route.Declared)
		}
		return 0, nil, fmt.Errorf("the render service answered %d, and not the route", res.StatusCode)
	}
	*later = res.Header.Get(typeScriptHeader) == typeScriptLater
	// its handler asked, and this process may not have heard the question
	if res.Header.Get(privateRenderHeader) != "" {
		markAsked(r.Context())
	}
	if filling {
		noteTypeScript(r.Context(), res.Header.Get(readHeader))
	}
	answer, err := io.ReadAll(io.LimitReader(res.Body, typeScriptAnswer+1))
	if err == nil && len(answer) > typeScriptAnswer {
		err = fmt.Errorf("the answer is over %d bytes", typeScriptAnswer)
	}
	return res.StatusCode, answer, err
}

// wildcardNames are the names a pattern gives the parts of its path
func wildcardNames(pattern string) []string {
	var out []string
	for i := 0; i < len(pattern); i++ {
		if pattern[i] != '{' {
			continue
		}
		start := i + 1
		for i < len(pattern) && pattern[i] != '}' && pattern[i] != '.' {
			i++
		}
		if name := pattern[start:i]; name != "$" && name != "" {
			out = append(out, name)
		}
	}
	return out
}

func typeScriptBusy(w http.ResponseWriter, r *http.Request) {
	if r.Context().Err() != nil {
		w.WriteHeader(statusClientClosed)
		return
	}
	w.Header().Set("Retry-After", "1")
	writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "too many of these are being answered; retry in a moment"})
}

func typeScriptDown(w http.ResponseWriter) {
	w.Header().Set("Retry-After", "1")
	writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "this route is not available; retry in a moment"})
}

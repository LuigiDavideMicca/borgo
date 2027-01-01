// Package borgo is the go side of the borgo framework: a route registry and
// a server bootstrap. API files register their handlers in init() via Handle,
// and main calls Serve. The core imposes no database and no dependencies.
package borgo

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path"
	"reflect"
	"regexp"
	"runtime"
	"runtime/debug"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/stopping"
)

// Version is the version of the borgo module, the same number as the npm
// packages and the git tag of the release. The release PR sets it: the
// marker below names the line to release-please-config.json's extra-files.
// TestVersionMatchesManifest fails the build when this disagrees with
// .release-please-manifest.json - but for a new major, which the tree carries
// before its release: Go takes no path ending in /v2 at a version that is not
// v2, so the two change together.
const Version = "2.0.0" // x-release-please-version

var (
	// init() registers on one goroutine, but an app may register lazily
	routesMu sync.Mutex
	routes   = map[string]http.HandlerFunc{}
	// latched when the mux is built, after the last refusal: a run that
	// would not start leaves Handle working
	served bool
	// the latch was set by the boot's check and no run has mounted yet:
	// whose it is to undo (owners.go)
	bootLatched bool
	patternRe   = regexp.MustCompile(`^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) /\S*$`)
	// the mux is the authority on pattern syntax and conflicts: registering
	// eagerly moves the panic from Serve to the offending Handle call
	patternCheck = http.NewServeMux()
)

// Handle registers a handler under a net/http method pattern,
// e.g. "GET /api/tasks" or "GET /api/tasks/{id}".
func Handle(pattern string, h http.HandlerFunc) {
	_, file, line, _ := runtime.Caller(1)
	register("borgo.Handle", pattern, h, false, file, line, "")
}

// register is Handle and HandleCrossSite, named by who called
//
// The owner is written in the same hold of the lock that takes the route
// and reads the latch: a route is never in the registry with nobody to
// answer for it, whatever runs beside this call. mount is the prefix of the
// package it was registered through, "" for a route of the app's.
func register(by, pattern string, h http.HandlerFunc, fromAnySite bool, file string, line int, mount string) {
	if !patternRe.MatchString(pattern) {
		panic(by + `: pattern must be "METHOD /path", e.g. "GET /api/tasks" or "GET /api/tasks/{id}"; got "` + pattern + `"`)
	}
	if h == nil {
		panic(by + `: nil handler for pattern "` + pattern + `"`)
	}
	routesMu.Lock()
	defer routesMu.Unlock()
	if served {
		panic(by + `: pattern "` + pattern + `" registered after borgo.Serve: the route table is already mounted, so this route would never be served; register in init() or before calling Serve`)
	}
	if _, dup := routes[pattern]; dup {
		panic(by + `: pattern "` + pattern + `" registered twice; each route file must use a unique method + path` + routeOwner(pattern))
	}
	validatePattern(by, pattern, file, line)
	if fromAnySite {
		crossSite[pattern] = true
		inner := h
		h = func(w http.ResponseWriter, r *http.Request) { inner(w, withholdSession(r)) }
	}
	routes[pattern] = h
	kind := "route"
	if fromAnySite {
		kind = "cross-site route"
	}
	recordOwner(kind, pattern, mount)
}

func validatePattern(by, pattern, file string, line int) {
	defer func() {
		if r := recover(); r != nil {
			msg := fmt.Sprintf("%s: invalid pattern %q: %v", by, pattern, r)
			if file != "" {
				msg += fmt.Sprintf(" (registered at %s:%d)", file, line)
			}
			panic(msg)
		}
	}()
	patternCheck.Handle(pattern, http.NotFoundHandler())
}

// the buffers writeJSON encodes into. A response's bytes are copied by
// whatever writes them, so the buffer is free again once Write has returned
var jsonBuffers sync.Pool

// a buffer that grew past this is dropped instead of parked: one large
// response must not pin its size in the pool
const jsonBufferKeep = 64 << 10

func parkJSONBuffer(buf *bytes.Buffer) bool {
	if buf.Cap() > jsonBufferKeep {
		return false
	}
	buf.Reset()
	jsonBuffers.Put(buf)
	return true
}

// writeJSON is the one writer: JSON, Error, the Auth handlers and BindError
// all end here
func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	buf, ok := jsonBuffers.Get().(*bytes.Buffer)
	if !ok {
		buf = new(bytes.Buffer)
	}
	// Encode writes what json.Marshal returns and the newline after it, into
	// a buffer that is reused where Marshal made a slice per response
	if err := json.NewEncoder(buf).Encode(v); err != nil {
		parkJSONBuffer(buf)
		// encoded before the status is committed: an unencodable value is a
		// 500, not a 200 with a truncated body
		log.Printf("borgo: a response does not encode as json: %v", err)
		w.WriteHeader(http.StatusInternalServerError)
		io.WriteString(w, `{"error":"response encoding failed"}`+"\n")
		return
	}
	w.Header().Set("Content-Length", strconv.Itoa(buf.Len()))
	w.WriteHeader(status)
	w.Write(buf.Bytes())
	// not deferred: a write that panics leaves a buffer nobody else is handed
	parkJSONBuffer(buf)
}

// JSON writes v as a JSON response with the given status code. Its type
// parameter is visible to static analysis: borgogen reads T from every JSON
// call in a handler to type the route for TypeScript.
func JSON[T any](w http.ResponseWriter, status int, v T) {
	writeJSON(w, status, v)
}

// Error writes v as a JSON response the typed bridge does not read: the
// refusals of a route - a 404, a 409 with the field it is about - which are
// not what the route answers on success and must not join its type.
//
// JSON leaves an error out of the type only when its status is a constant of
// 300 or more at the call. A helper that takes the status as a parameter
// hides it, and through JSON the refusal becomes part of every route that
// can refuse; this is what such a helper calls instead.
//
//	func fail(w http.ResponseWriter, status int, message string) {
//	    borgo.Error(w, status, ErrorBody{Error: message})
//	}
func Error(w http.ResponseWriter, status int, v any) {
	writeJSON(w, status, v)
}

// bindLimit caps request bodies decoded by Bind at 1 MB.
const bindLimit = 1 << 20

// Bind decodes the request body as JSON into T, reading at most 1 MB - use
// BindMax for routes that legitimately take more. borgogen reads T to type
// the route's request body for the TypeScript api client. On error, respond
// with BindError to get the right status.
//
// The request must declare Content-Type: application/json; anything else,
// a missing header included, is refused as 415.
func Bind[T any](r *http.Request) (T, error) {
	return BindMax[T](r, bindLimit)
}

var errContentType = errors.New("Content-Type must be application/json")

// BindMax is Bind with an explicit body size limit in bytes; limit <= 0
// disables the cap.
func BindMax[T any](r *http.Request, limit int64) (T, error) {
	if err := refuseTagged(reflect.TypeFor[T](), "borgo.Bind"); err != nil {
		var none T
		return none, err
	}
	return decodeBody[T](r, limit)
}

func decodeBody[T any](r *http.Request, limit int64) (T, error) {
	var v T
	// required, not merely checked when present: a cross-site fetch can send
	// a body with no Content-Type and no preflight (a Blob with an empty type
	// is CORS-safelisted), so an empty header must be refused too. Every
	// request that binds came same-origin or passed a preflight
	ct, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || ct != "application/json" {
		return v, errContentType
	}
	body := r.Body
	if limit > 0 {
		// no ResponseWriter to mark the connection close-after-reply on
		// overflow: the excess bytes may be read and discarded
		body = http.MaxBytesReader(nil, r.Body, limit)
	}
	dec := json.NewDecoder(body)
	if err := dec.Decode(&v); err != nil {
		return v, err
	}
	if _, err := dec.Token(); err != io.EOF {
		// a value that completes inside the limit can still overflow on the
		// trailing bytes, reported here and not from Decode: the
		// *http.MaxBytesError must survive for BindError to answer 413
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return v, err
		}
		return v, errors.New("unexpected data after JSON body")
	}
	// a NUL in any text of it is refused here, naming the field (bind_nul.go)
	if err := refuseNul(reflect.ValueOf(&v).Elem()); err != nil {
		return v, err
	}
	return v, nil
}

// BindError answers a Bind error: 413 when the body exceeded the limit,
// 415 for a non-JSON content type, 400 for anything else, as JSON.
func BindError(w http.ResponseWriter, err error) {
	// what a form said of itself, through BindValid: its fields, or its own
	// status and body
	if writeValidation(w, err) {
		return
	}
	status := bindErrorStatus(err)
	if status == http.StatusInternalServerError {
		// the app's mistake, already logged with the field named: the client
		// is told nothing about the server's types
		writeJSON(w, status, map[string]string{"error": "the server cannot read this form"})
		return
	}
	writeJSON(w, status, map[string]string{"error": err.Error()})
}

// Middleware wraps h in the chain borgo.Serve installs around its own routes:
// panic recovery, gzip, and the Set-Cookie/Cache-Control guard that runs as
// each response's headers commit. An app mounting borgo handlers on its own
// server should wrap its mux in it -
//
//	srv := &http.Server{Handler: borgo.Middleware(mux)}
//
// and gets the same guarantees borgo's own server has. Serve is defined in
// terms of this function, so the two cannot drift apart.
//
// Without it, only the orders borgo's own setters see are closed: SetSession
// then borgo.NoCache, or a hand-written Cache-Control, escapes, because there
// is no last moment on somebody else's mux. And nothing that touches
// Cache-Control may sit outside the wrapper: an outer defer that writes
// `public` after this has committed reaches the wire beside the cookie.
func Middleware(h http.Handler) http.Handler {
	// an app serving this on a server of its own gets the upload cleanup
	// borgo's ports carry (found by the verifier of hunt 3's fixes)
	return withFormCleanup(recoverMiddleware(gzipMiddleware(collectParsed(h))))
}

// recoverMiddleware answers a panicking handler with a 500 instead of letting
// net/http drop the connection. A response still in gzipMiddleware's buffer
// has not reached the wire, so a panic half way through a small body gets the
// 500 too; once bytes are committed the panic is only logged.
func recoverMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// a copy, where the app decides permissions: what the mux writes on it
		// is given back, as guardRequests does, or the front counts every
		// request of such an app under /api/*
		outer := r
		r, asked := watchPermissions(r)
		defer func() { outer.Pattern = r.Pattern }()
		rw := &recoverWriter{ResponseWriter: w, req: r, asked: asked}
		// watched for one question: was it read before the connection is taken
		if hasBody(r) {
			rw.body = r.Body
			r.Body = (*watchedBody)(rw)
			defer func() { r.Body = rw.body }()
		}
		defer func() {
			// the write paths commit from Write, WriteHeader and Flush; a
			// handler that staged a cookie and returned without writing
			// reaches none of them, and only this defer
			rw.commit()
			v := recover()
			if v == nil {
				return
			}
			if rw.taken != nil {
				// no response is left to answer on, and net/http closes
				// nothing it handed over; after the line below is written
				defer rw.taken.Close()
			}
			if v == http.ErrAbortHandler {
				panic(v) // net/http's own signal to drop the response
			}
			stack := debug.Stack()
			panicsTotal.Add(1)
			log.Printf("borgo: panic serving %s %s: %v\n%s", r.Method, logText(r.URL.Path, logPathMax), v, stack)
			reportPanic(r, v, stack)
			if !rw.wrote {
				// the staged headers belong to the abandoned response: a
				// Cache-Control would have a cdn hold the 500, a session cookie
				// would hand out a login the request never completed
				dropAbandonedHeaders(rw.Header())
				writeJSON(rw, http.StatusInternalServerError, map[string]string{"error": "internal server error"})
			} else {
				// part of a response went out and the rest never will: the
				// client must not read that part as the whole
				cutResponse(w, errPanicked)
			}
		}()
		next.ServeHTTP(rw, r)
	})
}

var errPanicked = errors.New("borgo: the handler panicked after part of the response")

// cutResponse marks a response as cut where a writer underneath can: the
// deadline writer of the public port (front_deadlines.go cut)
func cutResponse(w http.ResponseWriter, err error) {
	// a bound: an Unwrap that returns its own writer would walk for ever
	for depth := 0; w != nil && depth < 32; depth++ {
		if c, ok := w.(interface{ cut(error) }); ok {
			c.cut(err)
			return
		}
		u, ok := w.(interface{ Unwrap() http.ResponseWriter })
		if !ok {
			return
		}
		w = u.Unwrap()
	}
}

// connectionHeaders survive a response being replaced by the recovery's 500:
// they describe the connection or the negotiation, never the body that died.
// Vary: Accept-Encoding is set by gzipMiddleware before the handler runs and
// must reach a shared cache; Connection: close condemned the connection, not
// the body, and dropping it would return it to the keep-alive pool. Trailer
// and Transfer-Encoding frame the message being replaced, so they go.
// Canonical spellings only: a key written straight into the map as "vary" is
// dropped, and too little kept costs a cache hit where too much could carry
// the abandoned cookie onto the error.
var connectionHeaders = [...]string{"Connection", "Keep-Alive", "Vary"}

// dropAbandonedHeaders empties the header map of everything staged for a
// response that will not be sent, keeping what describes the connection it
// would have been sent over.
func dropAbandonedHeaders(h http.Header) {
	var kept [len(connectionHeaders)][]string
	for i, name := range connectionHeaders {
		kept[i] = h[name]
	}
	clear(h)
	for i, name := range connectionHeaders {
		if kept[i] != nil {
			h[name] = kept[i]
		}
	}
}

// recoverWriter records whether the response was committed, and forwards
// Flush and Unwrap so streaming handlers and http.ResponseController reach
// the real writer.
//
// Hijack is a method here and on every other writer of borgo's, so
// `w.(http.Hijacker)` and ResponseController.Hijack reach the same guard: one
// that refuses once bytes are buffered or committed, not a blind forward
// (hijack.go).
type recoverWriter struct {
	http.ResponseWriter
	wrote bool
	// the connection, once a handler took it: hijack.go
	taken net.Conn
	// the request, for the server whose shutdown ends what a handler took
	req *http.Request
	// the request's body when it has one, and whether it was read to its end
	body      io.ReadCloser
	bodyEnded bool
	// set once the app's permission check was asked for this request; nil in
	// an app that has none (permissions.go)
	asked *permissionMark
}

// commit runs the Set-Cookie/Cache-Control guard as the headers reach the
// wire, when every cookie the handler set is staged. gzipResponseWriter runs
// it too from commitHeader, but a handler that writes nothing never gets
// there; recoverMiddleware's defer does. A cookie set after the commit never
// reaches the wire at all, which is stock net/http and fails closed.
func (w *recoverWriter) commit() {
	if w.wrote {
		return
	}
	privateIfCookies(w.Header())
	if w.taken == nil {
		w.asked.settle(w.req, w.Header())
	}
}

func (w *recoverWriter) WriteHeader(status int) {
	// an informational 1xx leaves the response uncommitted: a handler that
	// panics right after sending early hints must still get its 500
	if status >= 100 && status < 200 {
		w.ResponseWriter.WriteHeader(status)
		return
	}
	w.commit()
	w.wrote = true
	w.ResponseWriter.WriteHeader(status)
}

func (w *recoverWriter) Write(p []byte) (int, error) {
	// net/http commits an implicit 200 on the first write without routing it
	// back through WriteHeader, so the guard has to run from here too
	w.commit()
	w.wrote = true
	return w.ResponseWriter.Write(p)
}

func (w *recoverWriter) Flush() { w.FlushError() }

// FlushError is what http.ResponseController asks for: whether it went out
func (w *recoverWriter) FlushError() error {
	if w.taken != nil {
		return http.ErrHijacked
	}
	w.commit()
	w.wrote = true
	return http.NewResponseController(w.ResponseWriter).Flush()
}

func (w *recoverWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

var startTime = time.Now()

// healthz answers the api's own liveness probe; the front server's /healthz
// aggregates it into the app-level view.
func healthz(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status": "ok",
		"uptime": time.Since(startTime).Seconds(),
	})
}

// envDuration reads a timeout override, e.g. BORGO_READ_HEADER_TIMEOUT=10s;
// "0" disables it. A malformed value is refused, not defaulted: defaulting
// would run the server on a timeout nobody chose and nothing prints.
func envDuration(name string, def time.Duration) (time.Duration, error) {
	v := os.Getenv(name)
	if v == "" {
		return def, nil
	}
	d, err := time.ParseDuration(v)
	if err != nil || d < 0 {
		// "0 disables" is true of every deadline and false of the one grace:
		// a shutdown grace of 0 is not "no grace", it is "wait for the last
		// request however long it takes". The refusal said the opposite of
		// what the value does (found by the verifier of phase 1)
		zero := `"0" disables`
		if name == "BORGO_SHUTDOWN_TIMEOUT" {
			zero = `"0" waits for every open request, however long`
		}
		return def, fmt.Errorf(`borgo: %s: invalid duration %q (want e.g. "5s"; %s)`, name, v, zero)
	}
	return d, nil
}

// envPort reads API_PORT here, before the registry is mounted, rather than
// letting net.Listen settle it afterwards. A value that is not a port number
// is refused, not defaulted: defaulting serves a typo on 3501 and the
// deployment is reachable at the wrong place.
func envPort() (string, error) {
	v := os.Getenv("API_PORT")
	if v == "" {
		return "3501", nil
	}
	n, err := strconv.Atoi(v)
	// digits only: Atoi takes "+80", net takes ":0080", and a typo produces
	// neither (":3501", "3501 ", "8080;ls")
	if err != nil || n < 0 || n > 65535 || strings.Trim(v, "0123456789") != "" {
		return "", fmt.Errorf(`borgo: API_PORT: invalid port %q (want 0-65535; unset uses 3501)`, v)
	}
	return v, nil
}

// envParentPID reads BORGO_PARENT_PID, the supervisor whose exit ends this run;
// 0 means nobody is watching. A malformed value is refused, not ignored: an
// ignored one is silently no watch, and on windows a force-killed borgo dev
// then leaves the api holding the port.
func envParentPID() (int, error) {
	v := os.Getenv("BORGO_PARENT_PID")
	if v == "" {
		return 0, nil
	}
	pid, err := strconv.Atoi(v)
	if err != nil || pid <= 0 {
		return 0, fmt.Errorf(`borgo: BORGO_PARENT_PID: invalid pid %q (want a positive integer; unset means no parent watch)`, v)
	}
	return pid, nil
}

// warnParentMismatch prints one line at boot when BORGO_PARENT_PID is not
// this process's parent: the pid is still watched, but waitParentExit's
// reparent branch is off and only the probe remains, which is better learned
// here than from an orphan. Called after the processExited probe: a pid
// already gone refuses the boot and is not also a mismatch.
func warnParentMismatch(pid, ppid int) {
	if pid <= 0 || pid == ppid {
		return
	}
	log.Printf("borgo: BORGO_PARENT_PID=%d is not this process's parent (%d): the reparent branch is off, only the probe is watching", pid, ppid)
}

// newServer configures the http server borgo.Serve runs. Read and write
// timeouts default to 0 on purpose: they are wall-clock deadlines on the
// whole request and would kill SSE streams - bodies are capped by Bind's 1 MB
// reader instead, and borgo.SSE clears the deadlines on its own connection.
// Each variable stays a literal in its envDuration call: envNamesDoNotCollide
// (packages/borgo/test/util.test.ts) greps them out of this file and fails on
// an alias.
func newServer(port string, handler http.Handler) (*http.Server, error) {
	readHeaderTimeout, err := envDuration("BORGO_READ_HEADER_TIMEOUT", 5*time.Second)
	if err != nil {
		return nil, err
	}
	readTimeout, err := envDuration("BORGO_READ_TIMEOUT", 0)
	if err != nil {
		return nil, err
	}
	writeTimeout, err := envDuration("BORGO_WRITE_TIMEOUT", 0)
	if err != nil {
		return nil, err
	}
	idleTimeout, err := envDuration("BORGO_IDLE_TIMEOUT", 2*time.Minute)
	if err != nil {
		return nil, err
	}
	addr, err := listenAddr(port)
	if err != nil {
		return nil, err
	}
	return &http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadHeaderTimeout: readHeaderTimeout,
		ReadTimeout:       readTimeout,
		WriteTimeout:      writeTimeout,
		IdleTimeout:       idleTimeout,
		ConnContext:       keepPublicConn,
	}, nil
}

// Serve mounts every registered route and listens. Under borgo start or borgo
// dev - with a render service named by BORGO_RENDER_URL - it answers the
// public PORT and keeps API_PORT (default 3501) on loopback for the render
// service; with none, an api-only app, it listens on API_PORT on every
// interface.
// It also answers GET /healthz, unless a registered route claims it. It blocks
// until the process is signalled, then shuts down gracefully; a listener that
// fails to start, or an environment CheckEnv refuses, is fatal.
//
// Use ServeContext to get the error back instead of exiting - a test or a
// program that embeds the api needs to be able to stop the server and carry on.
func Serve() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	// stop is also passed in: restoring the default handlers as shutdown
	// begins lets a second ctrl-c kill a shutdown that is taking too long
	if err := serveContext(ctx, stop); err != nil {
		log.Fatal(err)
	}
}

// ServeContext is Serve that returns instead of exiting. It mounts every
// registered route, listens as Serve does and blocks until ctx is cancelled or
// the parent process named by BORGO_PARENT_PID exits, then shuts down
// gracefully within BORGO_SHUTDOWN_TIMEOUT and returns nil. A listener that
// cannot start or stops on its own, a refusal from CheckEnv and a malformed
// BORGO_*_TIMEOUT all come back as errors, never as an exit or a panic, and
// the route registry stays open after any of them.
//
// When it returns, the port is released and every event stream this run was
// serving has ended.
func ServeContext(ctx context.Context) error {
	return serveContext(ctx, func() {})
}

// serveContext is the body of Serve and ServeContext. onShutdown runs once,
// the moment shutdown begins, before waiting for in-flight requests.
func serveContext(ctx context.Context, onShutdown func()) error {
	// every refusal, the bind included, comes before the registry is mounted:
	// a run that will not start must leave Handle working for a retry
	port, err := envPort()
	if err != nil {
		return err
	}
	if err := CheckEnv(); err != nil {
		return err
	}
	// what was registered, and by whom: a route a dependency slipped in, or
	// a package that registers more than the build read, stops the boot
	// The registries are closed before they are judged, so that nothing is
	// registered between the check and the mount; a run that stops before it
	// mounts opens them again
	if err := latchedBootCheck(); err != nil {
		return err
	}
	defer releaseBootLatch()
	// what the dependencies the app allowed did register: nothing else says it
	for _, line := range allowedLines() {
		log.Print(line)
	}
	srv, err := newServer(port, nil)
	if err != nil {
		return err
	}
	grace, err := envDuration("BORGO_SHUTDOWN_TIMEOUT", 10*time.Second)
	if err != nil {
		return err
	}
	// how long a stop signal is followed by serving as before, with /readyz
	// already at 503: the time a balancer takes to stop sending
	delay, err := envDuration("BORGO_SHUTDOWN_DELAY", 0)
	if err != nil {
		return err
	}
	draining.Store(false)
	parentPID, err := envParentPID()
	if err != nil {
		return err
	}
	if parentPID > 0 && processExited(parentPID) {
		// left to the watch, this run would mount, shut down at once and
		// report the abort as a clean nil
		return fmt.Errorf("borgo: parent process %d has already exited; not starting", parentPID)
	}
	warnParentMismatch(parentPID, os.Getppid())
	// a mirror of another server's app (mirror.go): no route of this binary
	// is mounted and no render service is asked for
	mirrorCfg, err := mirrorConfigFromEnv()
	if err != nil {
		return err
	}
	if mirrorCfg != nil {
		if os.Getenv("BORGO_RENDER_URL") != "" {
			return fmt.Errorf("borgo: %s is set under a render service: a mirror renders nothing and is started with `borgo mirror` (or the binary alone), not `borgo start`", mirrorOfEnv)
		}
		return serveMirror(ctx, onShutdown, mirrorCfg, grace, delay, parentPID)
	}
	// a render service to be the front of, and this run is that front; none,
	// and this is an api serving its own port as it always did
	renderer, err := renderURL()
	if err != nil {
		return err
	}
	if renderer != nil {
		return serveFront(ctx, onShutdown, renderer, port, grace, delay, parentPID)
	}
	if srv.Addr, err = apiOnlyAddr(port); err != nil {
		return err
	}
	if on, _ := strconv.ParseBool(os.Getenv("BORGO_API_LOOPBACK")); on && strings.HasPrefix(srv.Addr, "127.0.0.1:") {
		exportAnswers.Store(true)
		defer exportAnswers.Store(false)
	}
	// borgo export's api, on loopback for its loaders alone: the language
	// rules of a localePrefix "never" app, which no front is here to read
	if v := os.Getenv("BORGO_EXPORT_I18N"); v != "" && strings.HasPrefix(srv.Addr, "127.0.0.1:") {
		exportLanguageRules.Store(parseLanguageRules([]byte(v)))
	}
	// and the render service of that export, for the routes written in
	// TypeScript that its loaders call
	if v := os.Getenv("BORGO_EXPORT_RENDER"); v != "" && strings.HasPrefix(srv.Addr, "127.0.0.1:") && hasTypeScript() {
		if err := exportTypeScript(v); err != nil {
			return err
		}
		defer typeScript.Store(nil)
	}
	// bound here, not in ListenAndServe: a port in use is a refusal like the
	// others, with the registry untouched and no banner printed
	// https on this port, when the operator set the pair: not for the api of
	// an export, which is its own loaders' and on loopback
	var cert *frontTLS
	if !strings.HasPrefix(srv.Addr, "127.0.0.1:") || os.Getenv("BORGO_API_LOOPBACK") == "" {
		if cert, err = tlsFromEnv(); err != nil {
			return err
		}
	}
	ln, err := listenPublic(srv.Addr)
	if err != nil {
		return err
	}

	mux, patterns, latched := mountRoutes()
	serving := false
	defer func() {
		if !serving {
			undoRefusedRun(latched, ln)
		}
	}()
	defer serveTLSOn(srv, cert)()
	// the same public port protections the front applies, minus the one that
	// would break this shape. An api alone is still on a public port, and
	// what guarded it through 0.22 was the bun front server that is no
	// longer in front of it: without this, the same /api handler was bounded
	// and headered on port 3000 in front mode and bare here, and the thing
	// that flipped it was an environment variable nobody reads as a security
	// setting (found by the verifier of phase 1).
	//
	// Not the csrf check: nothing mints a csrf cookie in a deployment with
	// no pages, because minting it is a page render, so enforcing it here
	// would refuse every unsafe request rather than protect one. That is a
	// real asymmetry and it is written here rather than closed.
	security, err := securityFromEnv()
	if err != nil {
		return err
	}
	maxBody, err := envMaxBody()
	if err != nil {
		return err
	}
	maxAddress, err := envMaxURL()
	if err != nil {
		return err
	}
	setMaxURL(maxAddress)
	renders, err := envMaxRenders()
	if err != nil {
		return err
	}
	setMaxRenders(renders)
	cacheBytes, err := envCacheBytes()
	if err != nil {
		return err
	}
	setCacheBytes(cacheBytes)
	guard, err := guardFromEnv()
	if err != nil {
		return err
	}
	apiGuard.Store(guard)
	// the relay too: an api with no pages still has subscribers, on /ws of
	// this port, and borgo.Push reaches them from here
	relay, err := mountRelay(security)
	if err != nil {
		return err
	}
	// an api served alone is observed as the front observes its port: a
	// request id that is the request's and not the client's choosing, the
	// access log, the log format. They were read here and applied nowhere
	// (found while the docs of 1.1 were written)
	accessLog, err := accessLogEnabled()
	if err != nil {
		return err
	}
	if err := applyLogFormat(); err != nil {
		return err
	}
	// with TLS here and no proxy named, the port believes nobody
	believed := publicTrust(processTrust(), cert)
	country, err := countryFromEnv(believed)
	if err != nil {
		return err
	}
	countrySettings.Store(country)
	devAPI, _ := strconv.ParseBool(os.Getenv("BORGO_DEV"))
	timing, err := serverTimingEnabled(devAPI)
	if err != nil {
		return err
	}
	stopTracing, err := startTracing()
	if err != nil {
		return err
	}
	defer stopTracing()
	watch := observation{trusted: believed, accessLog: accessLog, country: country, timing: timing}
	if accessLog {
		watch.names = newPathNames(patterns, nil)
	}
	srv.Handler = observeRequests(nil, false, watch, apiOnlyHandler(security, maxBody, registeredMiddleware(), mux, relay))
	// armed before anything can connect, dropped however this run ends
	defer armStreamShutdown(srv)()
	printStartup(patterns, srv.Addr)
	// the jobs of borgo.Cron, once the port is bound: a run that refused
	// to start ran none of them
	defer servingEnded()
	if err := startCrons(); err != nil {
		return err
	}
	serving = true

	parentExited, stopWatchingParent := watchParent(parentPID)
	defer stopWatchingParent()

	errCh := make(chan error, 1)
	go func() { errCh <- servePublic(srv, ln, cert) }()
	select {
	case err := <-errCh:
		onShutdown()
		shutdownAll(grace, srv)
		return err
	case <-ctx.Done():
		if err := drain(delay, errCh); err != nil {
			onShutdown()
			shutdownAll(grace, srv)
			return err
		}
		onShutdown()
		shutdownAll(grace, srv)
	case <-parentExited:
		// on windows a force-killed supervisor delivers no signal. Nothing is
		// drained for: whoever would have waited is gone
		log.Print("borgo: parent process exited; shutting down")
		draining.Store(true)
		onShutdown()
		shutdownAll(grace, srv)
	}
	return nil
}

// serveFront is serveContext's body in front mode (front.go): the public
// port answers /api in-process and forwards the rest to the render service;
// a second, loopback-only listener on apiPort serves the same routes to the
// render service's loaders, behind the boot key. Both are refused before the
// registry is mounted, like the single listener above.
func serveFront(ctx context.Context, onShutdown func(), renderer *url.URL, apiPort string, grace, delay time.Duration, parentPID int) error {
	publicPort, err := envPublicPort()
	if err != nil {
		return err
	}
	key, err := internalKey()
	if err != nil {
		return err
	}
	renderTimeout, err := envDuration("BORGO_RENDER_TIMEOUT", defaultRenderTimeout)
	if err != nil {
		return err
	}
	// the checks bun ran before proxying /api come across with the route:
	// a switch that made the app less safe would not be a switch
	csrf, err := csrfEnforced()
	if err != nil {
		return err
	}
	security, err := securityFromEnv()
	if err != nil {
		return err
	}
	maxBody, err := envMaxBody()
	if err != nil {
		return err
	}
	maxAddress, err := envMaxURL()
	if err != nil {
		return err
	}
	setMaxURL(maxAddress)
	renders, err := envMaxRenders()
	if err != nil {
		return err
	}
	// every process of the render service, the first of which is renderer
	all := []*url.URL{renderer}
	if named := os.Getenv("BORGO_RENDER_URL"); named != "" {
		if all, err = renderURLs(named); err != nil {
			return err
		}
	}
	// the directory the two halves are joined by, when one is named: the
	// internal listener is a socket in it, and no loopback port is opened
	link, err := linkFromEnv()
	if err != nil {
		return err
	}
	// the default is what one event loop is asked at once, so it is each one's
	if os.Getenv("BORGO_MAX_RENDERS") == "" {
		renders *= len(all)
	}
	setMaxRenders(renders)
	cacheBytes, err := envCacheBytes()
	if err != nil {
		return err
	}
	setCacheBytes(cacheBytes)
	guard, err := guardFromEnv()
	if err != nil {
		return err
	}
	apiGuard.Store(guard)
	trusted, err := trustedProxies()
	if err != nil {
		return err
	}
	public, err := newServer(publicPort, nil)
	if err != nil {
		return err
	}
	publicTimeouts(public)
	// https and HTTP/2 on the public port, when the operator set the pair
	cert, err := tlsFromEnv()
	if err != nil {
		return err
	}
	// with TLS here and no proxy named, the public port believes nobody
	trusted = publicTrust(trusted, cert)
	internal, err := newServer(apiPort, nil)
	if err != nil {
		return err
	}
	// loopback only, by address and not by convention: the old topology
	// bound the api on every interface and called it internal
	internal.Addr = "127.0.0.1:" + apiPort
	publicLn, err := listenPublic(public.Addr)
	if err != nil {
		return err
	}
	var internalLn net.Listener
	if link != nil {
		internalLn, err = link.listen(linkAPISocket)
	} else {
		internalLn, err = net.Listen("tcp", internal.Addr)
	}
	if err != nil {
		publicLn.Close()
		return err
	}
	if link != nil {
		// the key is the operator's here, the same in two containers: named
		// by what a mismatch can be read off, never by itself
		log.Printf("borgo: the halves are joined by %s (BORGO_LINK_DIR): the api answers the render service on %s, and the key of the link has the fingerprint %s - the render service prints the same one", link.dir, link.socket(linkAPISocket), keyFingerprint(key))
	}

	mux, patterns, latched := mountRoutes()
	serving := false
	defer func() {
		if !serving {
			undoRefusedRun(latched, publicLn, internalLn)
		}
	}()
	defer serveTLSOn(public, cert)()
	api := Middleware(countBridgeSkew(bridge, mux))
	// read after mountRoutes latched the registry: nothing can register now
	app := registeredMiddleware()
	dev, _ := strconv.ParseBool(os.Getenv("BORGO_DEV"))
	outputs := readBuildOutputs(inventoryFile)
	// redirects.ts's hosts and trailing slash, from the first request on
	site, err := siteFromBuild(siteFile)
	if err != nil {
		return err
	}
	if err := tenantsAtBoot(site.rules.sites); err != nil {
		return err
	}
	// a cdn in front: read in dev too, so a refusal is the same in both;
	// applied in production alone, where the assets carry hashed names and
	// pages are cached at all
	assetOrigin, err := assetOriginFromEnv()
	if err != nil {
		return err
	}
	cdn, err := cdnFromEnv()
	if err != nil {
		return err
	}
	purges, err := purgeConfigFromEnv()
	if err != nil {
		return err
	}
	// the mirrors this origin believes, each by its own key: the purge
	// config read the same list, and refused it already if it was wrong
	var mirrors []mirrorTarget
	if purges != nil {
		mirrors = purges.mirrors
	}
	if dev {
		assetOrigin, cdn, purges = "", false, nil
	}
	security.useAssetOrigin(assetOrigin)
	if security != nil {
		security.cdn = cdn
	}
	assets := newAssetIndexLogged(outputs, dev)
	assets.crossOrigin = assetOrigin != ""
	// /_image, when images.ts turns it on: refused here, before a port is
	// served, when a format it lists has no encoder in this binary
	builds := &frontBuilds{api: api, key: key, timeout: renderTimeout, purges: purges}
	images, err := newRuntimeImages(imagesFile, builds.publicFile, cdn, imageCacheDirFromEnv())
	if err != nil {
		return err
	}
	if images != nil {
		if images.remote != nil {
			// a pattern of images.ts that names this machine is honoured
			// under borgo dev and nowhere else
			images.remote.setDev(dev)
			images.remote.announce()
		}
	}
	defer liveImages.Store(nil)
	var purging *purging
	if !dev {
		purging = startPurges(purges)
		defer purging.stop()
		// once, at boot: an invalidation that does not reach the cdn would
		// otherwise be a page that stays old there with nothing said
		if gaps := purgeGaps(purges, registeredPurgeHook() != nil); cdn && gaps != "" {
			log.Print("borgo: BORGO_CDN: " + gaps)
		}
	}
	// the page cache, production only like the asset index: dev rebuilds
	// under stable names and a cached page would fight the reload
	var pages *isr
	if !dev {
		pages = newIsr(nil, isrPersistFromEnv(outputs), func(line string) { log.Print("borgo: " + line) })
	}
	defer setFrontIsr(nil)
	defer frontPolicies.Store(nil)
	defer frontBridge.Store(nil)
	defer typeScript.Store(nil)
	metricsOn, err := metricsEnabled()
	if err != nil {
		return err
	}
	accessLog, err := accessLogEnabled()
	if err != nil {
		return err
	}
	if err := applyLogFormat(); err != nil {
		return err
	}
	country, err := countryFromEnv(trusted)
	if err != nil {
		return err
	}
	countrySettings.Store(country)
	timing, err := serverTimingEnabled(dev)
	if err != nil {
		return err
	}
	stopTracing, err := startTracing()
	if err != nil {
		return err
	}
	defer stopTracing()
	var counters *metrics
	if metricsOn {
		counters = newMetrics(startTime)
		counters.proto = cert != nil
	}
	// on only with the counters on, which vitalsEnabled holds it to
	renderDownExit, err := envRenderDownExit()
	if err != nil {
		return err
	}
	vitalsOn, err := vitalsEnabled()
	if err != nil {
		return err
	}
	var vitals *vitalsBook
	if vitalsOn && counters != nil {
		vitals = newVitalsBook()
		counters.vitals = vitals
	}
	relay, err := mountRelay(security)
	if err != nil {
		return err
	}
	// borgo dev's fast-refresh channel: the browser's stream on the public
	// port, the pokes on the internal one, nothing in production
	var devCh *devChannel
	var pokes http.Handler
	if dev {
		devCh = newDevChannel()
		pokes = devCh.pokes()
	}
	builds.opts = frontOptions{
		csrf:           csrf,
		security:       security,
		maxBody:        maxBody,
		renderDownExit: renderDownExit,
		servesTLS:      cert != nil,
		trusted:        trusted,
		metrics:        counters,
		access:         accessLog,
		apiPatterns:    patterns,
		dev:            dev,
		app:            app,
		ws:             relay,
		devCh:          devCh,
		country:        country,
		cdn:            cdn,
		assetOrigin:    assetOrigin,
		ownCSP:         security != nil && security.ownCSP,
		mirrors:        mirrors,
		timing:         timing,
		vitals:         vitals,
	}
	// the build of this boot, and the way in for the ones after it (reload.go)
	first := &servedBuild{id: outputs.build, boot: os.Getenv("BORGO_RENDER_BOOT"), site: site, assets: assets, pages: pages, images: images}
	builds.make(first, all)
	builds.serve(first)
	public.Handler = builds
	internal.Handler = internalHandler(key, app, api, pokes)
	if !dev && link == nil {
		internal.Handler = builds.orders(internal.Handler)
	}
	defer drainingBuild.Store(nil)
	defer servingBuild.Store(nil)
	defer armStreamShutdown(public)()
	defer armStreamShutdown(internal)()
	renderShown, apiShown := bannerCables(link, internal.Addr, renderer)
	printFrontStartup(patterns, public.Addr, apiShown, renderShown, len(all))
	defer servingEnded()
	if err := startCrons(); err != nil {
		return err
	}
	serving = true

	parentExited, stopWatchingParent := watchParent(parentPID)
	defer stopWatchingParent()

	errCh := make(chan error, 2)
	go func() { errCh <- servePublic(public, publicLn, cert) }()
	go func() { errCh <- internal.Serve(internalLn) }()
	both := func() {
		// the purges of the last requests go out under the same grace
		ctx, cancel := context.WithCancel(context.Background())
		if grace > 0 {
			ctx, cancel = context.WithTimeout(context.Background(), grace)
		}
		defer cancel()
		shutdownAll(grace, public, internal)
		purging.flush(ctx)
	}
	select {
	case err := <-errCh:
		// one listener down is the run down: half a front answers half
		// the requests, which reads as an app with a bug rather than one
		// that stopped
		onShutdown()
		both()
		return err
	case <-ctx.Done():
		if err := drain(delay, errCh); err != nil {
			onShutdown()
			both()
			return err
		}
		onShutdown()
		both()
	case <-parentExited:
		log.Print("borgo: parent process exited; shutting down")
		draining.Store(true)
		onShutdown()
		both()
	}
	return nil
}

// mountRoutes snapshots the registry into a mux, adds /healthz unless a route
// claims it, and returns the patterns sorted for the banner. The latch is set
// in the same hold of the lock as the snapshot: a Handle landing between the
// two would be accepted and never mounted. latched says it was this call that
// set it, which is whose it is to undo.
func mountRoutes() (mux *http.ServeMux, patterns []string, latched bool) {
	mux = http.NewServeMux()
	routesMu.Lock()
	patterns = make([]string, 0, len(routes))
	for pattern, handler := range routes {
		mux.HandleFunc(pattern, handler)
		patterns = append(patterns, pattern)
	}
	_, healthzTaken := routes["GET /healthz"]
	// closed by the boot's check and mounted by nobody yet: this run's too
	latched = !served || bootLatched
	bootLatched = false
	mountCrossSite(mux)
	served = true
	routesMu.Unlock()
	if !healthzTaken {
		mux.HandleFunc("GET /healthz", healthz)
	}
	// an api served alone has no render service to wait for
	if _, taken := routes["GET /readyz"]; !taken {
		mux.Handle("GET /readyz", readyz(nil))
	}
	sort.Slice(patterns, func(i, j int) bool {
		a, b := strings.SplitN(patterns[i], " ", 2), strings.SplitN(patterns[j], " ", 2)
		if a[1] != b[1] {
			return a[1] < b[1]
		}
		return a[0] < b[0]
	})
	return mux, patterns, latched
}

// undoRefusedRun gives back what a run took before a setting refused it: the
// ports, which the corrected run binds again, and the registry, unless
// another run had mounted it first.
func undoRefusedRun(latched bool, listeners ...net.Listener) {
	for _, ln := range listeners {
		ln.Close()
	}
	if latched {
		routesMu.Lock()
		served = false
		routesMu.Unlock()
	}
}

// watchParent returns a channel that closes when the process named by pid
// exits, and the func that ends the watch. For pid 0 the channel is nil
// (blocks forever) and the stop is a no-op.
//
// The stop is not optional: nothing else ends the watcher's wait, and
// ServeContext runs more than once per process.
func watchParent(pid int) (<-chan struct{}, func()) {
	if pid <= 0 {
		return nil, func() {}
	}
	stop := make(chan struct{})
	ch := make(chan struct{})
	go func() {
		// a cancelled watch observed nothing: closing ch would report an
		// exit that never happened
		if waitParentExit(pid, stop) {
			close(ch)
		}
	}()
	return ch, sync.OnceFunc(func() { close(stop) })
}

// shutdownAll shuts the servers down and stops what was added to
// internal/stopping, a jobs.Queue among them, all at once and under the one
// grace: the work a request left behind is given what the request was given
func shutdownAll(grace time.Duration, servers ...*http.Server) {
	// a socket the service manager handed over is left first: this process's
	// copy is closed, what was accepted is served for a moment more, and
	// what arrives from here on waits in the socket for the next process
	if h := handed.Load(); h != nil {
		leaveHanded(h)
	}
	var wg sync.WaitGroup
	for _, srv := range servers {
		wg.Go(func() { shutdown(srv, grace) })
	}
	wg.Go(func() {
		ctx := context.Background()
		if grace > 0 {
			var cancel context.CancelFunc
			ctx, cancel = context.WithTimeout(ctx, grace)
			defer cancel()
		}
		stopping.Run(ctx)
	})
	wg.Wait()
}

// shutdown stops accepting and lets in-flight requests finish; anything still
// open when the grace expires is cut, so the process always exits. A grace of
// 0 waits for the last request however long it takes.
func shutdown(srv *http.Server, grace time.Duration) {
	ctx := context.Background()
	if grace > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, grace)
		defer cancel()
	}
	if srv.Shutdown(ctx) != nil {
		log.Printf("borgo: %v shutdown grace elapsed with requests still open; closing them", grace)
		srv.Close()
	}
}

// CheckEnv settles the session and push environment while somebody is still
// watching the terminal. Serve and ServeContext call it before they bind;
// call it yourself at startup if you mount borgo's handlers on your own
// server, or the first request that writes a cookie is where you find out.
// It logs the warnings and returns the refusals, never exits: the caller may
// be a test binary or an embedder with cleanup of its own.
//
// SESSION_SECURE is refused when it is not a boolean, not read as false: that
// issued a cookie the browser sends back over plain http. An unset
// SESSION_SECRET passes, and is logged the first time a session is asked
// for, since borgo already refuses to issue or verify a session without one; a short one is refused, because a handful of bytes can
// be searched offline from a single captured cookie, and a warning let that
// run in production.
//
// BORGO_HASH_SLOTS is re-read rather than replayed from init: a refusal
// frozen at init would outlive the correction and leave ServeContext dead for
// the life of the process. Init is the only place the cap can be sized, so a
// corrected value arriving later is logged as too late.
func CheckEnv() error {
	slots, err := hashSlotCount()
	if err != nil {
		return err
	}
	// compared, not guarded on the variable being set: unsetting it after
	// init asks for the default while the process keeps the cap it was given
	if slots != cap(hashSlots) {
		log.Printf("borgo: the hash-slot cap is fixed at %d for the life of this process; the environment now asks for %d (BORGO_HASH_SLOTS is read once, at package init)", cap(hashSlots), slots)
	}
	if _, err := sessionSecure(); err != nil {
		return err
	}
	if err := tlsEnvRefusal(); err != nil {
		return err
	}
	if err := linkEnvRefusal(); err != nil {
		return err
	}
	if err := inheritEnvRefusal(); err != nil {
		return err
	}
	if _, err := listenAddr("0"); err != nil {
		return err
	}
	if _, err := guardFromEnv(); err != nil {
		return err
	}
	if _, err := securityFromEnv(); err != nil {
		return err
	}
	if _, err := loginAttemptCount(); err != nil {
		return err
	}
	if _, err := permissionEnv(); err != nil {
		return err
	}
	if err := attributesRefusal(); err != nil {
		return err
	}
	if _, err := connCapFromEnv(wsSockets.name, defaultMaxSockets); err != nil {
		return err
	}
	if _, err := connCapFromEnv("BORGO_MAX_CONNECTIONS_PER_CLIENT", defaultMaxPerClient); err != nil {
		return err
	}
	if _, err := connCapFromEnv("BORGO_MAX_BODIES_PER_CLIENT", defaultMaxBodiesPerClient); err != nil {
		return err
	}
	if _, err := connCapFromEnv("BORGO_WS_HANDSHAKES_PER_CLIENT", defaultWsHandshakesPerClient); err != nil {
		return err
	}
	if _, err := connCapFromEnv("BORGO_WS_HANDSHAKES_PER_SESSION", defaultWsHandshakesPerSession); err != nil {
		return err
	}
	if _, err := connCapFromEnv(hijackedConns.name, defaultMaxHijacked); err != nil {
		return err
	}
	if _, err := connCapFromEnv(sseStreams.name, defaultMaxStreams); err != nil {
		return err
	}
	if err := keepEnvRefusal(); err != nil {
		return err
	}
	if err := retiredPushEnv(); err != nil {
		return err
	}
	if _, err := wsAllowNoOriginFromEnv(); err != nil {
		return err
	}
	if _, err := accessLogEnabled(); err != nil {
		return err
	}
	if _, err := vitalsEnabled(); err != nil {
		return err
	}
	if _, err := countryFromEnv(nil); err != nil {
		return err
	}
	if _, err := envDuration("BORGO_SHUTDOWN_DELAY", 0); err != nil {
		return err
	}
	if err := previousSecretsRefusal(); err != nil {
		return err
	}
	if _, err := logFormat(); err != nil {
		return err
	}
	if _, err := serverTimingEnabled(false); err != nil {
		return err
	}
	if _, _, err := otelFromEnv(); err != nil {
		return err
	}
	secret := os.Getenv("SESSION_SECRET")
	switch {
	case secret == "":
		// an app with no sessions is not told of routes it does not have.
		// One that has them - borgogen saw the use in api/, or the app said
		// so with UsesSessions - is refused here in production since 2.0,
		// and warned under borgo dev. Anything neither saw still learns at
		// the first session use (sessionSecret). the short-key case below
		// is a boot refusal for everybody - a weak key is a mistake, not an
		// omission
		if err := sessionsWithoutSecret(); err != nil {
			return err
		}
	case len(secret) < sessionSecretMinLen:
		return fmt.Errorf(
			"borgo: SESSION_SECRET is %d bytes; it must be at least %d (openssl rand -base64 48). "+
				"A key this short can be searched offline from one captured cookie, so borgo refuses "+
				"to start rather than sign with it",
			len(secret), sessionSecretMinLen,
		)
	}
	return nil
}

func colorEnabled() bool {
	if os.Getenv("NO_COLOR") != "" {
		return false
	}
	fi, err := os.Stdout.Stat()
	return err == nil && fi.Mode()&os.ModeCharDevice != 0
}

// printStartup prints the address as it is listened on: ":3501" is every
// interface, "127.0.0.1:3501" is BORGO_HOST's
func printStartup(patterns []string, addr string) {
	var dim, sage, terra, reset string
	if colorEnabled() {
		dim, sage, terra, reset = "\x1b[2m", "\x1b[38;5;108m", "\x1b[38;5;173m", "\x1b[0m"
	}
	home, ok, dot := "⌂", "✓", "·"
	if !consoleUnicode() {
		home, ok, dot = "^", "+", "-"
	}
	if os.Getenv("BORGO_RELOAD") != "" {
		fmt.Printf("  %s%s%s api restarted on %s\n", sage, ok, reset, addr)
		return
	}
	fmt.Printf("\n  %s%s%s api %s%s %s%s\n", terra, home, reset, dim, dot, addr, reset)
	for _, p := range patterns {
		parts := strings.SplitN(p, " ", 2)
		fmt.Printf("  %s%-7s%s %s\n", sage, parts[0], reset, parts[1])
	}
	printRelayNotice(terra, reset)
}

// the rule the relay runs under, when there is something to say: no
// CanSubscribe registered is every topic open in dev and every subscription
// refused in production, and either is worth a line nobody can miss
func printRelayNotice(terra, reset string) {
	dev, _ := strconv.ParseBool(os.Getenv("BORGO_DEV"))
	if n := wsPolicyNotice(dev); n != "" {
		fmt.Printf("  %s%s%s\n", terra, n, reset)
	}
	if n := trustNotice(dev); n != "" {
		fmt.Printf("  %s%s%s\n", terra, n, reset)
	}
}

// trustNotice is the banner's line on whose X-Forwarded-For is believed,
// while the default is the one 1.5.0 changed: an app upgraded behind a proxy
// on another container or host is told at boot, before its first visitor,
// that the proxy is no longer believed unasked. Nothing to say under dev,
// whose proxy is borgo's own, or once the variable names anything
func trustNotice(dev bool) string {
	if dev || !trustUnset() {
		return ""
	}
	said := ""
	if tenants.Load() != nil {
		said = ". This app has tenants: the names a stranger invents are then counted against every visitor, and a new tenant's first request waits behind them"
	}
	return "BORGO_TRUSTED_PROXIES is unset: X-Forwarded-For is believed from loopback alone, no longer from the private ranges (1.5.0). " +
		"Behind a proxy in another container or on another host, name it - an address, a cidr, or \"private\" for the old rule - or every visitor is counted as the proxy" + said
}

// bannerCables is what the banner says of the two inner ends: an address
// where one listens, and the socket file where the halves are joined by
// BORGO_LINK_DIR or the render service is named by unix: - there the api's
// server still carries 127.0.0.1:$API_PORT as its Addr and the render
// service a name that never resolves, and neither is what listens
func bannerCables(link *frontLink, internalAddr string, renderer *url.URL) (render, api string) {
	// Redacted: a password written in BORGO_RENDER_URL is not the banner's
	// to print, nor the log's that keeps it
	render, api = renderer.Redacted(), internalAddr
	if socket := linkSocketOf(renderer.Host); socket != "" {
		render = socket + " (a socket, no port)"
	}
	if link != nil {
		api = link.socket(linkAPISocket) + " (a socket, no port)"
	}
	return render, api
}

// printFrontStartup is printStartup for front mode: the public port first,
// then where the two halves meet, so an operator reading the banner sees
// which address is theirs and which is the cable.
func printFrontStartup(patterns []string, publicAddr, internalAddr, renderer string, processes int) {
	more := ""
	if processes > 1 {
		more = fmt.Sprintf(" and %d more", processes-1)
	}
	var dim, sage, terra, reset string
	if colorEnabled() {
		dim, sage, terra, reset = "\x1b[2m", "\x1b[38;5;108m", "\x1b[38;5;173m", "\x1b[0m"
	}
	home, ok, dot := "⌂", "✓", "·"
	if !consoleUnicode() {
		home, ok, dot = "^", "+", "-"
	}
	if os.Getenv("BORGO_RELOAD") != "" {
		fmt.Printf("  %s%s%s front restarted on %s\n", sage, ok, reset, publicAddr)
		return
	}
	fmt.Printf("\n  %s%s%s borgo %s%s %s%s\n", terra, home, reset, dim, dot, publicAddr, reset)
	fmt.Printf("  %srender %s %s%s\n", dim, dot, renderer+more, reset)
	fmt.Printf("  %sapi    %s %s (internal)%s\n", dim, dot, internalAddr, reset)
	for _, p := range patterns {
		parts := strings.SplitN(p, " ", 2)
		fmt.Printf("  %s%-7s%s %s\n", sage, parts[0], reset, parts[1])
	}
	printRelayNotice(terra, reset)
}

// apiOnlyAddr is where an api with no render service listens: every
// interface, as a deployment of one needs - or loopback, when borgo export
// runs it for the loaders of the pages it writes and for nobody else (found
// by the verifier of phase 7). A value ParseBool cannot read is refused
// rather than read as off: off is the open answer
func apiOnlyAddr(port string) (string, error) {
	v := os.Getenv("BORGO_API_LOOPBACK")
	if v == "" {
		return listenAddr(port)
	}
	loopback, err := strconv.ParseBool(v)
	if err != nil {
		return "", fmt.Errorf("borgo: BORGO_API_LOOPBACK=%q is not a boolean", v)
	}
	if loopback {
		return "127.0.0.1:" + port, nil
	}
	return listenAddr(port)
}

// apiOnlyHandler is the public port of an api with no pages: the protections
// the front applies, and api/middleware.go guarding it exactly as it guards
// the front; /ws is the relay's, behind the same guards, nil when there is
// none.
func apiOnlyHandler(security *securityConfig, maxBody int64, app *appMiddleware, mux http.Handler, ws http.Handler) http.Handler {
	var routed http.Handler = Middleware(countBridgeSkew(bridge, mux))
	if ws != nil {
		api := routed
		routed = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if path.Clean(r.URL.Path) == "/ws" {
				ws.ServeHTTP(w, r)
				return
			}
			api.ServeHTTP(w, r)
		})
	}
	guarded := progressDeadlines(guardRequests(limitBody(maxBody, withSessionOnce(withholdFromCrossSite(withAppMiddleware(app, routed))))))
	// honoured only behind the internal key, which this shape has none of:
	// dropped all the same, so the app reads the header the same way in
	// both shapes - absent (found by the verifier of phase 7)
	// the headers outside the slash refusal, as on the front: its 400 is an answer of this port too
	return withFormCleanup(security.middleware(refuseSlashAlias(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if refuseNoTarget(w, r) {
			return
		}
		if rules := exportLanguageRules.Load(); rules != nil {
			r = withExportLanguage(r, rules)
		}
		untrustedForwarded.see(r, processTrust())
		dropStatedNames(r)
		if refuseLongURL(w, r, maxURL(0)) {
			return
		}
		switch cleaned := path.Clean(r.URL.Path); {
		case cleaned == "/healthz" || cleaned == "/readyz":
			setKind(r, kindMonitor)
		case ws != nil && cleaned == "/ws":
			setKind(r, kindWebSocket)
		default:
			setKind(r, kindAPI)
		}
		if cleaned := path.Clean(r.URL.Path); cleaned != "/healthz" && cleaned != "/readyz" {
			if serveTenantAsk(w, r, processTrust()) {
				return
			}
			ok := false
			if w, r, ok = serveTenant(w, r, processTrust()); !ok {
				return
			}
		}
		guarded.ServeHTTP(w, r)
	}))))
}

// internalHandler is the loaders' way in. The app's middleware guards it as
// it guards the public port, or a loader would reach an api path the browser
// cannot; the //borgo:export functions answer only here, behind the key and
// ahead of the app's middleware: export.go says why.
func internalHandler(key string, app *appMiddleware, api http.Handler, pokes http.Handler) http.Handler {
	// the dev channel's pokes are borgo's own, like the exports: behind the
	// key, ahead of the app's middleware, and nothing in production
	inner := withDevPokes(pokes, withSessionOnce(withPermissions(withExports(withholdFromCrossSite(withAppMiddleware(app, api))))))
	// behind the key the caller is the render service, on this machine: the
	// id it passes on is the one the front gave the page's request
	// and the trace it passes on is the page request's, with the hop to it as
	// the parent of each call: a span of its own, and the call's time counted
	// toward the render's Server-Timing
	identified := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == purgedPath {
			servePurged(w, r)
			return
		}
		if purges.on.Load() {
			w = &purgeStating{ResponseWriter: w}
		}
		started := time.Now()
		// believed whatever address the request carries: requireInternalKey
		// has put the visitor's in RemoteAddr by now, and the id and the
		// trace are the render service's word, not the visitor's
		r = identify(w, r, everyPeer)
		trace := startTrace(r, everyPeer, traceSampler())
		r = r.WithContext(withTrace(r.Context(), trace, nil))
		sw := &statusWriter{ResponseWriter: w}
		if _, asked, ok := statedTenant(sw, r); ok {
			r = asked
			watchFill(sw, r, inner)
		}
		took := time.Since(started)
		countRenderCall(r, took)
		if trace.sampled && activeExporter() != nil {
			status := int(sw.status)
			if status == 0 {
				status = http.StatusOK
			}
			route, logged := "/api/*", "/api/*"
			if r.Pattern != "" {
				route, logged = r.Pattern, loggedPath(r.URL.Path, &routeLabel{pattern: r.Pattern}, nil)
			}
			recordSpan(trace, serverSpan(r, trace, route, kindAPI, logged, status, started, started.Add(took), ""))
		}
	})
	return withFormCleanup(requireInternalKey(key, refuseSlashAlias(identified)))
}

// everyPeer is the trusted list of a listener whose callers have already
// proved who they are - the internal one, behind the boot's key
var everyPeer = func() []*net.IPNet {
	_, v4, _ := net.ParseCIDR("0.0.0.0/0")
	_, v6, _ := net.ParseCIDR("::/0")
	return []*net.IPNet{v4, v6}
}()

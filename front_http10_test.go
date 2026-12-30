package borgo

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
)

// An HTTP/1.0 client - nginx's proxy_http_version by default, ab -k - behind
// the server borgo builds: what the deadline writer does for a response that
// was cut must cost a response that ends well nothing, not its length, not
// its keep-alive.

func servedByNewServer(t testing.TB, h http.Handler) string {
	t.Helper()
	return servedWithTimeout(t, h, 2*time.Second)
}

func servedWithTimeout(t testing.TB, h http.Handler, writeTimeout time.Duration) string {
	t.Helper()
	srv, err := newServer("0", h)
	if err != nil {
		t.Fatal(err)
	}
	srv.WriteTimeout = writeTimeout
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go srv.Serve(ln)
	t.Cleanup(func() { srv.Close() })
	return ln.Addr().String()
}

// everything the server sends for the requests, until it closes
func rawBytes(t testing.TB, addr, requests string) ([]byte, error) {
	t.Helper()
	conn, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	io.WriteString(conn, requests)
	conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	return io.ReadAll(conn)
}

var dateLine = regexp.MustCompile(`(?m)^Date: [^\r]*\r\n`)

const (
	get10       = "GET / HTTP/1.0\r\nHost: app.test\r\n\r\n"
	head10      = "HEAD / HTTP/1.0\r\nHost: app.test\r\n\r\n"
	keepAlive10 = "GET / HTTP/1.0\r\nHost: app.test\r\nConnection: keep-alive\r\n\r\n" + get10
	get11       = "GET / HTTP/1.1\r\nHost: app.test\r\nConnection: close\r\n\r\n"
	// past the end of every file here: http.ServeContent answers 416
	range10 = "GET / HTTP/1.0\r\nHost: app.test\r\nRange: bytes=999999999-\r\n\r\n"
)

func http10Handlers(t testing.TB) map[string]http.HandlerFunc {
	small := filepath.Join(t.TempDir(), "small.bin")
	large := filepath.Join(t.TempDir(), "large.bin")
	os.WriteFile(small, bytes.Repeat([]byte("s"), 300), 0o600)
	os.WriteFile(large, bytes.Repeat([]byte("l"), 100_000), 0o600)
	body := func(n int) []byte { return bytes.Repeat([]byte("x"), n) }
	copyFile := func(name string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			f, err := os.Open(name)
			if err != nil {
				return
			}
			defer f.Close()
			w.Header().Set("Content-Type", "application/octet-stream")
			io.Copy(w, f)
		}
	}
	return map[string]http.HandlerFunc{
		"nothing":            func(w http.ResponseWriter, r *http.Request) {},
		"small":              func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "hello world") },
		"the buffer exactly": func(w http.ResponseWriter, r *http.Request) { w.Write(body(2048)) },
		"one byte more":      func(w http.ResponseWriter, r *http.Request) { w.Write(body(2049)) },
		"two writes that fit": func(w http.ResponseWriter, r *http.Request) {
			w.Write(body(2000))
			w.Write(body(48))
		},
		"two writes that do not": func(w http.ResponseWriter, r *http.Request) {
			w.Write(body(2000))
			w.Write(body(49))
		},
		"flushed": func(w http.ResponseWriter, r *http.Request) {
			io.WriteString(w, "first,")
			w.(http.Flusher).Flush()
			io.WriteString(w, "second")
		},
		"streamed": func(w http.ResponseWriter, r *http.Request) {
			for i := 0; i < 10; i++ {
				w.Write(body(10_000))
			}
		},
		"declared": func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Length", "5000")
			w.Write(body(5000))
		},
		"not modified": func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNotModified) },
		"no content":   func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) },
		"a body on a 304": func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusNotModified)
			w.Write(body(3000))
		},
		"a small file copied": copyFile(small),
		"a large file copied": copyFile(large),
		"a file served": func(w http.ResponseWriter, r *http.Request) {
			http.ServeFile(w, r, large)
		},
		"a content served": func(w http.ResponseWriter, r *http.Request) {
			f, err := os.Open(large)
			if err != nil {
				return
			}
			defer f.Close()
			http.ServeContent(w, r, "large.bin", time.Time{}, f)
		},
		"under http.TimeoutHandler": http.TimeoutHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Write(body(3000))
		}), time.Second, "late").ServeHTTP,
		"a flushed 204": func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusNoContent)
			w.(http.Flusher).Flush()
		},
		"a flushed 304": func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusNotModified)
			w.(http.Flusher).Flush()
		},
	}
}

// With the deadline writer in the chain and without it, the bytes of the
// response are the same: it adds nothing and takes nothing where nothing fails
func TestTheDeadlineWriterChangesNoByteOfAResponseThatEndsWell(t *testing.T) {
	for name, h := range http10Handlers(t) {
		with := servedByNewServer(t, progressDeadlines(Middleware(h)))
		without := servedByNewServer(t, Middleware(h))
		for kind, requests := range map[string]string{"GET": get10, "HEAD": head10, "keep-alive": keepAlive10, "HTTP/1.1": get11, "a range past the end": range10} {
			for i := 0; i < 10; i++ {
				got, err := rawBytes(t, with, requests)
				want, wantErr := rawBytes(t, without, requests)
				got, want = dateLine.ReplaceAll(got, nil), dateLine.ReplaceAll(want, nil)
				if err != nil || wantErr != nil || !bytes.Equal(got, want) {
					t.Errorf("%s, %s, run %d: with the deadline writer %d bytes (%v), without it %d bytes (%v)\nwith:    %.300q\nwithout: %.300q", name, kind, i, len(got), err, len(want), wantErr, got, want)
					break
				}
			}
		}
	}
}

func TestAnHTTP10ResponseKeepsItsLengthAndItsKeepAlive(t *testing.T) {
	handlers := http10Handlers(t)
	served := map[string]string{}
	for name, h := range handlers {
		served[name] = servedByNewServer(t, progressDeadlines(Middleware(h)))
	}
	head := func(raw []byte) string {
		h, _, _ := bytes.Cut(raw, []byte("\r\n\r\n"))
		return string(h)
	}
	body := func(raw []byte) []byte {
		_, b, _ := bytes.Cut(raw, []byte("\r\n\r\n"))
		return b
	}
	for i := 0; i < 200; i++ {
		raw, err := rawBytes(t, served["small"], get10)
		if err != nil || !strings.Contains(head(raw), "Content-Length: 11\r") || string(body(raw)) != "hello world" {
			t.Fatalf("small, run %d: %q, %v", i, raw, err)
		}
		raw, err = rawBytes(t, served["small"], keepAlive10)
		if err != nil || strings.Count(string(raw), "hello world") != 2 || !strings.Contains(head(raw), "Connection: keep-alive") {
			t.Fatalf("keep-alive, run %d: the second request on the connection was not answered: %q, %v", i, raw, err)
		}
		raw, err = rawBytes(t, served["small"], head10)
		if err != nil || !strings.Contains(head(raw), "Content-Length: 11") || len(body(raw)) != 0 {
			t.Fatalf("HEAD, run %d: %q, %v", i, raw, err)
		}
		for name, status := range map[string]string{"not modified": "304", "no content": "204"} {
			raw, err = rawBytes(t, served[name], get10)
			if err != nil || !strings.HasPrefix(string(raw), "HTTP/1.0 "+status) || len(body(raw)) != 0 {
				t.Fatalf("%s, run %d: %q, %v", name, i, raw, err)
			}
		}
		raw, err = rawBytes(t, served["the buffer exactly"], get10)
		if err != nil || !strings.Contains(head(raw), "Content-Length: 2048\r") || len(body(raw)) != 2048 {
			t.Fatalf("2048 bytes, run %d: %.200q, %d bytes of body, %v", i, head(raw), len(body(raw)), err)
		}
		raw, err = rawBytes(t, served["one byte more"], get10)
		if err != nil || strings.Contains(head(raw), "Content-Length") || len(body(raw)) != 2049 {
			t.Fatalf("2049 bytes, run %d: %.200q, %d bytes of body, %v: the whole body and a clean end", i, head(raw), len(body(raw)), err)
		}
		raw, err = rawBytes(t, served["flushed"], get10)
		if err != nil || string(body(raw)) != "first,second" {
			t.Fatalf("flushed, run %d: %q, %v: the whole body and a clean end", i, raw, err)
		}
		raw, err = rawBytes(t, served["streamed"], get10)
		if err != nil || len(body(raw)) != 100_000 {
			t.Fatalf("streamed, run %d: %d bytes of body, %v: the whole body and a clean end", i, len(body(raw)), err)
		}
	}
}

// A handler that panics after part of a body went out: the client must not
// take that part for the whole, whether the panic is recovered or not
func TestAPanicAfterPartOfABodyIsNotACleanEnd(t *testing.T) {
	part := bytes.Repeat([]byte("p"), 3000)
	partFile := filepath.Join(t.TempDir(), "part.bin")
	os.WriteFile(partFile, bytes.Repeat(part, 30), 0o600)
	for name, value := range map[string]any{"a panic the middleware recovers": "boom", "http.ErrAbortHandler": http.ErrAbortHandler} {
		addr := servedByNewServer(t, progressDeadlines(Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/octet-stream")
			if r.URL.Path == "/file" {
				// the part goes by the file path of ReadFrom
				if f, err := os.Open(partFile); err == nil {
					defer f.Close()
					io.Copy(w, f)
				}
			} else {
				w.Write(part)
				w.(http.Flusher).Flush()
			}
			panic(value)
		}))))
		for proto, request := range map[string]string{"HTTP/1.0": get10, "HTTP/1.1": get11, "HTTP/1.0, a file": strings.Replace(get10, "GET / ", "GET /file ", 1), "HTTP/1.1, a file": strings.Replace(get11, "GET / ", "GET /file ", 1)} {
			for i := 0; i < 20; i++ {
				conn, err := net.Dial("tcp", addr)
				if err != nil {
					t.Fatal(err)
				}
				io.WriteString(conn, request)
				conn.SetReadDeadline(time.Now().Add(10 * time.Second))
				res, err := http.ReadResponse(bufio.NewReader(conn), nil)
				if err == nil {
					_, err = io.ReadAll(res.Body)
				}
				conn.Close()
				if err == nil {
					t.Errorf("%s, %s, run %d: the client read a body that ended well", name, proto, i)
					break
				} else if i == 0 {
					t.Logf("%s, %s: the client sees %v", name, proto, portless(err))
				}
			}
		}
	}
}

func portless(err error) string {
	return regexp.MustCompile(`127\.0\.0\.1:\d+`).ReplaceAllString(err.Error(), "127.0.0.1:P")
}

// A stream written by the handler and flushed by a ticker beside it - the
// shape of a proxy's flush interval - under the race detector
func TestAResponseFlushedBesideItsWritesHasNoRace(t *testing.T) {
	chunk := bytes.Repeat([]byte("c"), 700)
	addr := servedByNewServer(t, progressDeadlines(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/octet-stream")
		done := make(chan struct{})
		var wg sync.WaitGroup
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-done:
					return
				default:
					w.(http.Flusher).Flush()
				}
			}
		}()
		for i := 0; i < 300; i++ {
			w.Write(chunk)
		}
		close(done)
		wg.Wait()
	})))
	for proto, request := range map[string]string{"HTTP/1.0": get10, "HTTP/1.1": get11} {
		for i := 0; i < 5; i++ {
			conn, err := net.Dial("tcp", addr)
			if err != nil {
				t.Fatal(err)
			}
			io.WriteString(conn, request)
			conn.SetReadDeadline(time.Now().Add(10 * time.Second))
			res, err := http.ReadResponse(bufio.NewReader(conn), nil)
			if err != nil {
				t.Fatal(err)
			}
			got, err := io.ReadAll(res.Body)
			conn.Close()
			if err != nil || len(got) != 300*len(chunk) {
				t.Fatalf("%s: %d bytes, %v", proto, len(got), err)
			}
		}
	}
}

func BenchmarkASmallResponse(b *testing.B) {
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "hello world") })
	streamed := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		buf := make([]byte, 1024)
		for i := 0; i < 8; i++ {
			w.Write(buf)
		}
	})
	for _, c := range []struct {
		name    string
		handler http.Handler
		request string
	}{
		{"HTTP10/small/without", h, get10},
		{"HTTP10/small/with", progressDeadlines(h), get10},
		{"HTTP11/small/without", h, get11},
		{"HTTP11/small/with", progressDeadlines(h), get11},
		{"HTTP10/8x1KiB/without", streamed, get10},
		{"HTTP10/8x1KiB/with", progressDeadlines(streamed), get10},
		{"HTTP11/8x1KiB/without", streamed, get11},
		{"HTTP11/8x1KiB/with", progressDeadlines(streamed), get11},
	} {
		b.Run(c.name, func(b *testing.B) {
			addr := servedByNewServer(b, c.handler)
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				if raw, err := rawBytes(b, addr, c.request); err != nil || len(raw) == 0 {
					b.Fatal(err)
				}
			}
		})
	}
}

// The write timeout is how long a client may take a write, never how long a
// handler may think: a handler silent for longer than the timeout - before
// its first byte, between two, or after its last - sends its whole response
func TestAHandlerSilentForLongerThanTheWriteTimeoutLosesNothing(t *testing.T) {
	const timeout, silence = 300 * time.Millisecond, 450 * time.Millisecond
	body := bytes.Repeat([]byte("b"), 3000)
	handlers := map[string]http.HandlerFunc{
		"silent then returns": func(w http.ResponseWriter, r *http.Request) {
			w.Write(body)
			time.Sleep(silence)
		},
		"write, flush, write, silent, returns": func(w http.ResponseWriter, r *http.Request) {
			w.Write(body[:1000])
			w.(http.Flusher).Flush()
			w.Write(body[1000:])
			time.Sleep(silence)
		},
		"nothing, then everything": func(w http.ResponseWriter, r *http.Request) {
			time.Sleep(silence)
			w.Write(body)
		},
		"nothing, then a small answer": func(w http.ResponseWriter, r *http.Request) {
			time.Sleep(silence)
			w.Write(body[:11])
		},
		"a small answer, then silent": func(w http.ResponseWriter, r *http.Request) {
			w.Write(body[:11])
			time.Sleep(silence)
		},
	}
	for name, h := range handlers {
		want := len(body)
		if strings.Contains(name, "small") {
			want = 11
		}
		addr := servedWithTimeout(t, progressDeadlines(Middleware(h)), timeout)
		for proto, request := range map[string]string{"HTTP/1.0": get10, "HTTP/1.1": get11} {
			var wg sync.WaitGroup
			said := make(chan string, 50)
			for i := 0; i < 50; i++ {
				wg.Add(1)
				go func() {
					defer wg.Done()
					conn, err := net.Dial("tcp", addr)
					if err != nil {
						said <- err.Error()
						return
					}
					defer conn.Close()
					io.WriteString(conn, request)
					conn.SetReadDeadline(time.Now().Add(20 * time.Second))
					res, err := http.ReadResponse(bufio.NewReader(conn), nil)
					if err != nil {
						said <- "no response: " + portless(err)
						return
					}
					got, err := io.ReadAll(res.Body)
					if err != nil || len(got) != want {
						said <- fmt.Sprintf("%d of %d bytes, %v", len(got), want, err)
					}
				}()
			}
			wg.Wait()
			close(said)
			if n := len(said); n > 0 {
				t.Errorf("%s, %s: %d of 50 responses were lost, the first: %s", name, proto, n, portless(errors.New(<-said)))
			}
		}
	}
}

// The same over TLS, where the writer covers HTTP/1.1 and HTTP/2
func TestAHandlerSilentForLongerThanTheWriteTimeoutOverTLS(t *testing.T) {
	// a machine that is busy may hold a write back for some hundred milliseconds:
	// the timeout is well over that, and the eight are waited for together
	const timeout, silence = 1200 * time.Millisecond, 1600 * time.Millisecond
	body := bytes.Repeat([]byte("b"), 3000)
	name := filepath.Join(t.TempDir(), "file.bin")
	os.WriteFile(name, bytes.Repeat([]byte("f"), 102_400), 0o600)
	for name, h := range map[string]http.HandlerFunc{
		"silent then returns": func(w http.ResponseWriter, r *http.Request) {
			w.Write(body)
			time.Sleep(silence)
		},
		"nothing, then everything": func(w http.ResponseWriter, r *http.Request) {
			time.Sleep(silence)
			w.Write(body)
		},
		"a file served, then silent": func(w http.ResponseWriter, r *http.Request) {
			http.ServeFile(w, r, name)
			time.Sleep(silence)
		},
		"a file copied under a limit, then silent": func(w http.ResponseWriter, r *http.Request) {
			f, err := os.Open(name)
			if err != nil {
				return
			}
			defer f.Close()
			w.Header().Set("Content-Type", "application/octet-stream")
			io.CopyN(w, f, 102_400)
			time.Sleep(silence)
		},
	} {
		want := len(body)
		if strings.Contains(name, "file") {
			want = 102_400
		}
		for _, h2 := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s, HTTP/2 %v", name, h2), func(t *testing.T) {
				t.Parallel()
				var served http.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.URL.Path != "/warm" {
						h(w, r)
					}
				})
				// the files go to the deadline writer itself, by its ReadFrom,
				// under the writer of the public port as borgo.Serve stacks them
				if !strings.Contains(name, "file") {
					served = Middleware(served)
				}
				srv := httptest.NewUnstartedServer(observeRequests(nil, false, observation{}, progressDeadlines(served)))
				srv.Config.WriteTimeout = timeout
				srv.EnableHTTP2 = h2
				srv.StartTLS()
				// no gzip: its writer holds a small body until the handler's end
				srv.Client().Transport.(*http.Transport).DisableCompression = true
				// the handshake first, on its own request: net/http bounds it by
				// the smallest timeout of the server, the write timeout here,
				// and a handshake slower than that on a busy machine is not
				// what this test is about. The timed requests reuse the connection
				if res, err := srv.Client().Get(srv.URL + "/warm"); err == nil {
					io.Copy(io.Discard, res.Body)
					res.Body.Close()
				}
				for i := 0; i < 5; i++ {
					res, err := srv.Client().Get(srv.URL)
					var got []byte
					if err == nil {
						got, err = io.ReadAll(res.Body)
						res.Body.Close()
					}
					if err != nil || len(got) != want || (res.ProtoMajor == 2) != h2 {
						t.Errorf("run %d: %d of %d bytes, %v", i, len(got), want, err)
						break
					}
				}
				srv.Close()
			})
		}
	}
}

// A goroutine the handler left behind writes after the handler returned:
// the writer has ended, changes no socket option and resets nothing
func TestAWriteAfterTheHandlerReturnedResetsNothing(t *testing.T) {
	body := bytes.Repeat([]byte("b"), 3000)
	addr := servedByNewServer(t, progressDeadlines(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Write(body)
		go func() {
			for i := 0; i < 50; i++ {
				w.Write([]byte("late"))
				w.(http.Flusher).Flush()
			}
		}()
	})))
	reset := 0
	for i := 0; i < 200; i++ {
		raw, err := rawBytes(t, addr, get10)
		_, got, _ := bytes.Cut(raw, []byte("\r\n\r\n"))
		if err != nil || len(got) < len(body) {
			reset++
			if reset == 1 {
				t.Logf("run %d: %d bytes of body, %v", i, len(got), err)
			}
		}
	}
	if reset > 0 {
		t.Errorf("%d of 200 complete responses were reset or short", reset)
	}
}

type wrapsItself struct{ http.ResponseWriter }

func (w wrapsItself) Unwrap() http.ResponseWriter { return w }

func TestCuttingAResponseStopsAtAWriterThatUnwrapsToItself(t *testing.T) {
	done := make(chan struct{})
	go func() {
		cutResponse(wrapsItself{httptest.NewRecorder()}, errPanicked)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("cutResponse is still walking a writer that unwraps to itself")
	}
}

// An event stream over HTTP/2 to a client that stops reading: borgo.SSE
// bounds each of its writes at sseWriteTimeout, the stream is reset there and
// the handler's goroutine ends. The lull between two writes of a page clears
// a deadline; it must leave the stream's own alone
func TestAStalledEventStreamOverHTTP2IsCutAtItsOwnDeadline(t *testing.T) {
	ended := make(chan time.Duration, 1)
	srv := httptest.NewUnstartedServer(progressDeadlines(Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		began := time.Now()
		defer func() { ended <- time.Since(began) }()
		s, err := SSE(w, r)
		if err != nil {
			return
		}
		// frames smaller than HTTP/2's 4 kB buffer: each is only buffered
		// by its write, and it is the flush after it that waits for the client
		event := strings.Repeat("e", 1024)
		for s.Send("tick", event) == nil {
		}
	}))))
	srv.Config.WriteTimeout = time.Minute
	srv.EnableHTTP2 = true
	srv.StartTLS()
	defer srv.Close()
	res, err := srv.Client().Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.ProtoMajor != 2 {
		t.Fatalf("answered over %s", res.Proto)
	}
	// the body is never read: the windows fill and the server's write waits
	select {
	case took := <-ended:
		if took < sseWriteTimeout-time.Second || took > sseWriteTimeout+4*time.Second {
			t.Errorf("the handler ended after %v: want the stream's own %v", took.Round(100*time.Millisecond), sseWriteTimeout)
		}
	case <-time.After(sseWriteTimeout + 6*time.Second):
		t.Errorf("the handler is still writing %v after the client stopped reading: nothing bounds the stream", sseWriteTimeout+6*time.Second)
	}
}

// A goroutine the handler left behind flushes after the handler panicked:
// the writer is closed to it then too, and net/http's flush - a nil pointer
// after the response is over - is never reached
func TestAFlushAfterAPanicReachesNothing(t *testing.T) {
	late := make(chan error, 1)
	addr := servedByNewServer(t, progressDeadlines(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write(bytes.Repeat([]byte("p"), 3000))
		w.(http.Flusher).Flush()
		go func() {
			time.Sleep(100 * time.Millisecond)
			late <- http.NewResponseController(w).Flush()
		}()
		panic(http.ErrAbortHandler)
	})))
	rawBytes(t, addr, get11)
	select {
	case err := <-late:
		if err == nil {
			t.Error("the flush after the panic was passed on")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the goroutine left behind never flushed")
	}
}

// One byte of a frame that belongs to no stream waits no longer than a
// write of a response does
func TestTheHTTP2ByteTimeoutIsNoLongerThanTheWriteTimeout(t *testing.T) {
	for write, want := range map[time.Duration]time.Duration{0: h2PingAfter, 5 * time.Second: 5 * time.Second, time.Minute: h2PingAfter} {
		if got := h2WriteByteTimeout(write); got != want {
			t.Errorf("a write timeout of %v gives %v, want %v", write, got, want)
		}
	}
}

package borgo

import (
	"bufio"
	"bytes"
	"io"
	"net"
	"net/http"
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
	srv, err := newServer("0", h)
	if err != nil {
		t.Fatal(err)
	}
	srv.WriteTimeout = 2 * time.Second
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
	}
}

// With the deadline writer in the chain and without it, the bytes of the
// response are the same: it adds nothing and takes nothing where nothing fails
func TestTheDeadlineWriterChangesNoByteOfAResponseThatEndsWell(t *testing.T) {
	for name, h := range http10Handlers(t) {
		with := servedByNewServer(t, progressDeadlines(Middleware(h)))
		without := servedByNewServer(t, Middleware(h))
		for kind, requests := range map[string]string{"GET": get10, "HEAD": head10, "keep-alive": keepAlive10, "HTTP/1.1": get11} {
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
	for name, value := range map[string]any{"a panic the middleware recovers": "boom", "http.ErrAbortHandler": http.ErrAbortHandler} {
		addr := servedByNewServer(t, progressDeadlines(Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/octet-stream")
			w.Write(part)
			w.(http.Flusher).Flush()
			panic(value)
		}))))
		for proto, request := range map[string]string{"HTTP/1.0": get10, "HTTP/1.1": get11} {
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

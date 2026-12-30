package borgo

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// A file through borgo's writers: handed to the writer underneath only where
// the gzip writer has stepped aside, never past the declared length, and the
// same bytes on the wire as a handler with no writer around it.

func fileOfBytes(t *testing.T, n int) (string, []byte) {
	t.Helper()
	content := make([]byte, n)
	for i := range content {
		content[i] = byte('a' + i%23)
	}
	name := filepath.Join(t.TempDir(), "download.bin")
	if err := os.WriteFile(name, content, 0o644); err != nil {
		t.Fatal(err)
	}
	return name, content
}

// kernelRecorder stands where the connection's writer does and says what it
// was handed: the test's sendfile
type kernelRecorder struct {
	*httptest.ResponseRecorder
	handed []string
}

func (k *kernelRecorder) ReadFrom(src io.Reader) (int64, error) {
	said := fmt.Sprintf("%T", src)
	if lr, ok := src.(*io.LimitedReader); ok {
		said = fmt.Sprintf("%d of %T", lr.N, lr.R)
	}
	k.handed = append(k.handed, said)
	return io.Copy(k.ResponseRecorder.Body, src)
}

// plainRecorder has no ReadFrom, as an HTTP/2 stream has none
type plainRecorder struct{ http.ResponseWriter }

func TestTheKernelPathIsTakenOnlyWhereGzipSteppedAside(t *testing.T) {
	name, content := fileOfBytes(t, 100_000)
	serveFile := func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, name) }
	copyFile := func(header map[string]string, bytes int64) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			f, err := os.Open(name)
			if err != nil {
				t.Error(err)
				return
			}
			defer f.Close()
			for k, v := range header {
				w.Header().Set(k, v)
			}
			io.Copy(w, io.LimitReader(f, bytes))
		}
	}
	cases := []struct {
		name    string
		handler http.HandlerFunc
		header  map[string]string
		handed  []string
		body    []byte
	}{
		{"ServeFile, whole", serveFile, nil, []string{"100000 of *os.File"}, content},
		{"ServeFile, whole, to a client that takes gzip", serveFile, map[string]string{"Accept-Encoding": "gzip"}, []string{"100000 of *os.File"}, content},
		{"ServeFile, one range", serveFile, map[string]string{"Range": "bytes=10-50009"}, []string{"50000 of *os.File"}, content[10:50010]},
		// several ranges are a multipart body net/http writes through a pipe
		{"ServeFile, two ranges", serveFile, map[string]string{"Range": "bytes=0-9,20-29"}, nil, nil},
		// compressible, no ranges: the gzip writer must see the bytes
		{"a copy the gzip writer compresses", copyFile(map[string]string{"Content-Type": "text/plain"}, 100_000), map[string]string{"Accept-Encoding": "gzip"}, nil, nil},
		// passthrough, but no declared length to hold the kernel to
		{"a copy with no declared length", copyFile(map[string]string{"Content-Type": "text/plain", "Accept-Ranges": "bytes"}, 100_000), nil, nil, content},
		{"a copy with its length declared and ranges accepted", copyFile(map[string]string{"Content-Length": "100000", "Accept-Ranges": "bytes"}, 100_000), nil, []string{"100000 of *os.File"}, content},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			rec := &kernelRecorder{ResponseRecorder: httptest.NewRecorder()}
			r := httptest.NewRequest("GET", "/download.bin", nil)
			for k, v := range c.header {
				r.Header.Set(k, v)
			}
			Middleware(c.handler).ServeHTTP(rec, r)
			if fmt.Sprint(rec.handed) != fmt.Sprint(c.handed) {
				t.Errorf("the writer underneath was handed %v, want %v", rec.handed, c.handed)
			}
			if c.body != nil && !bytes.Equal(rec.Body.Bytes(), c.body) {
				t.Errorf("%d bytes of body, want %d", rec.Body.Len(), len(c.body))
			}
		})
	}
	t.Run("not a file", func(t *testing.T) {
		rec := &kernelRecorder{ResponseRecorder: httptest.NewRecorder()}
		Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Length", "100000")
			w.Header().Set("Accept-Ranges", "bytes")
			// no WriterTo and no file: a body from somewhere else
			io.Copy(w, io.LimitReader(struct{ io.Reader }{bytes.NewReader(content)}, 100_000))
		})).ServeHTTP(rec, httptest.NewRequest("GET", "/", nil))
		if len(rec.handed) != 0 || !bytes.Equal(rec.Body.Bytes(), content) {
			t.Errorf("handed %v, %d bytes", rec.handed, rec.Body.Len())
		}
	})
	t.Run("a writer with no ReadFrom, as an HTTP/2 stream", func(t *testing.T) {
		rec := httptest.NewRecorder()
		Middleware(http.HandlerFunc(serveFile)).ServeHTTP(plainRecorder{rec}, httptest.NewRequest("GET", "/download.bin", nil))
		if !bytes.Equal(rec.Body.Bytes(), content) {
			t.Errorf("%d bytes of body", rec.Body.Len())
		}
	})
	t.Run("the public port sends it in pieces, the deadline moving before each", func(t *testing.T) {
		rec := &kernelRecorder{ResponseRecorder: httptest.NewRecorder()}
		r := httptest.NewRequest("GET", "/download.bin", nil)
		r = r.WithContext(context.WithValue(r.Context(), http.ServerContextKey, &http.Server{WriteTimeout: time.Minute}))
		counted := &statusWriter{ResponseWriter: rec}
		progressDeadlines(Middleware(http.HandlerFunc(serveFile))).ServeHTTP(counted, r)
		want := []string{"32768 of *os.File", "32768 of *os.File", "32768 of *os.File", "1696 of *os.File"}
		if fmt.Sprint(rec.handed) != fmt.Sprint(want) {
			t.Errorf("handed %v, want %v", rec.handed, want)
		}
		if !bytes.Equal(rec.Body.Bytes(), content) || counted.bytes != int64(len(content)) || counted.status != 200 {
			t.Errorf("%d bytes of body, %d counted, status %d", rec.Body.Len(), counted.bytes, counted.status)
		}
	})
}

// the kernel's copy does not count against Content-Length as Write does: a
// handler whose length is shorter than what it copies would have its extra
// bytes read by the client as the start of the next response
func TestTheKernelPathNeverPassesTheDeclaredLength(t *testing.T) {
	name, content := fileOfBytes(t, 4096)
	rec := &kernelRecorder{ResponseRecorder: httptest.NewRecorder()}
	var copyErr error
	Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f, _ := os.Open(name)
		defer f.Close()
		w.Header().Set("Content-Length", "100")
		w.Header().Set("Accept-Ranges", "bytes")
		_, copyErr = io.Copy(w, io.LimitReader(f, 4096))
	})).ServeHTTP(rec, httptest.NewRequest("GET", "/", nil))
	if fmt.Sprint(rec.handed) != "[100 of *os.File]" {
		t.Errorf("handed %v", rec.handed)
	}
	// the recorder takes what a connection would refuse; the real refusal is
	// on the wire, below
	_ = copyErr
	srv := httptest.NewServer(Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f, _ := os.Open(name)
		defer f.Close()
		w.Header().Set("Content-Length", "100")
		w.Header().Set("Accept-Ranges", "bytes")
		if _, err := io.Copy(w, io.LimitReader(f, 4096)); err != http.ErrContentLength {
			t.Errorf("the copy past the length answered %v, want http.ErrContentLength", err)
		}
	})))
	defer srv.Close()
	got := exchange(t, srv.URL, "GET / HTTP/1.1\r\nHost: app.test\r\nConnection: close\r\n\r\n")
	_, body, _ := strings.Cut(got, "\r\n\r\n")
	if body != string(content[:100]) {
		t.Errorf("%d bytes of body on the wire, want the 100 declared", len(body))
	}
}

// what a client reads through borgo's writers is what it reads from the
// handler with nothing around it, on both chains and over HTTP/2
func TestAFileIsTheSameBytesThroughTheWriters(t *testing.T) {
	name, _ := fileOfBytes(t, 300_000)
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("ETag", `"v1"`)
		http.ServeFile(w, r, name)
	})
	requests := map[string]func(*http.Request){
		"whole":             func(*http.Request) {},
		"a range":           func(r *http.Request) { r.Header.Set("Range", "bytes=1000-200999") },
		"the last bytes":    func(r *http.Request) { r.Header.Set("Range", "bytes=-500") },
		"several ranges":    func(r *http.Request) { r.Header.Set("Range", "bytes=0-99,5000-5099") },
		"a range past it":   func(r *http.Request) { r.Header.Set("Range", "bytes=400000-500000") },
		"head":              func(r *http.Request) { r.Method = "HEAD" },
		"if-none-match":     func(r *http.Request) { r.Header.Set("If-None-Match", `"v1"`) },
		"a gzip client":     func(r *http.Request) { r.Header.Set("Accept-Encoding", "gzip") },
		"if-range, stale":   func(r *http.Request) { r.Header.Set("Range", "bytes=0-9"); r.Header.Set("If-Range", `"v0"`) },
		"a malformed range": func(r *http.Request) { r.Header.Set("Range", "bytes=9-1") },
	}
	plain := httptest.NewServer(h)
	defer plain.Close()
	wrapped := map[string]*httptest.Server{
		"borgo.Middleware": httptest.NewServer(Middleware(h)),
		"the public port":  httptest.NewUnstartedServer(observeRequests(nil, false, observation{}, progressDeadlines(Middleware(h)))),
		"HTTP/2":           httptest.NewUnstartedServer(observeRequests(nil, false, observation{}, progressDeadlines(Middleware(h)))),
	}
	wrapped["the public port"].Config.WriteTimeout = time.Minute
	wrapped["the public port"].Start()
	wrapped["HTTP/2"].EnableHTTP2 = true
	wrapped["HTTP/2"].Config.WriteTimeout = time.Minute
	wrapped["HTTP/2"].StartTLS()
	for _, srv := range wrapped {
		defer srv.Close()
	}
	answer := func(srv *httptest.Server, edit func(*http.Request)) (int, http.Header, []byte) {
		r, _ := http.NewRequest("GET", srv.URL+"/download.bin", nil)
		edit(r)
		// the transport must not negotiate gzip of its own
		client := srv.Client()
		if tr, ok := client.Transport.(*http.Transport); ok {
			tr.DisableCompression = true
		}
		res, err := client.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		return res.StatusCode, res.Header, body
	}
	// a multipart answer names a boundary net/http draws at random
	comparable := func(h http.Header, body []byte) (string, string) {
		kind := h.Get("Content-Type")
		if _, boundary, ok := strings.Cut(kind, "boundary="); ok {
			return strings.ReplaceAll(kind, boundary, "B"), strings.ReplaceAll(string(body), boundary, "B")
		}
		return kind, string(body)
	}
	for what, edit := range requests {
		status, header, body := answer(plain, edit)
		kind, text := comparable(header, body)
		for chain, srv := range wrapped {
			gotStatus, gotHeader, gotBody := answer(srv, edit)
			gotKind, gotText := comparable(gotHeader, gotBody)
			if gotStatus != status || gotText != text || gotKind != kind {
				t.Errorf("%s through %s: %d with %d bytes of %s, want %d with %d of %s", what, chain, gotStatus, len(gotBody), gotKind, status, len(body), kind)
			}
			for _, name := range []string{"Content-Length", "Content-Range", "Accept-Ranges", "Etag", "Last-Modified", "Content-Encoding"} {
				if gotHeader.Get(name) != header.Get(name) {
					t.Errorf("%s through %s: %s is %q, want %q", what, chain, name, gotHeader.Get(name), header.Get(name))
				}
			}
		}
	}
}

// a file that shrinks between the length being declared and the bytes being
// sent: the client gets a short body and a closed connection, never a hang
// and never bytes of anything else
func TestAFileTruncatedWhileItIsSent(t *testing.T) {
	name, content := fileOfBytes(t, 200_000)
	srv := httptest.NewServer(Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f, err := os.Open(name)
		if err != nil {
			t.Error(err)
			return
		}
		defer f.Close()
		w.Header().Set("Content-Length", "200000")
		w.Header().Set("Accept-Ranges", "bytes")
		w.WriteHeader(200)
		if err := os.Truncate(name, 1000); err != nil {
			t.Error(err)
		}
		io.Copy(w, io.LimitReader(f, 200_000))
	})))
	defer srv.Close()
	got := exchange(t, srv.URL, "GET / HTTP/1.1\r\nHost: app.test\r\n\r\n")
	_, body, _ := strings.Cut(got, "\r\n\r\n")
	if body != string(content[:1000]) {
		t.Errorf("%d bytes of body, want the 1000 the file still had", len(body))
	}
}

// a reader that stops is cut a write timeout after it stopped; one that
// keeps reading, however long the whole download takes, is not.
//
// The reader is in this process: a machine that does not run the test for
// longer than the write timeout makes it a reader that stopped, and the cut
// is then the server keeping its word. So the reader times its own reads,
// and a cut after a pause of its own is said as that and tried again.
func TestADownloadIsCutForAReaderThatStoppedAndNotForASlowOne(t *testing.T) {
	big := filepath.Join(t.TempDir(), "big.bin")
	f, err := os.Create(big)
	if err != nil {
		t.Fatal(err)
	}
	const size = 64 << 20
	if err := f.Truncate(size); err != nil {
		t.Fatal(err)
	}
	f.Close()
	ended := make(chan time.Duration, 8)
	srv := httptest.NewUnstartedServer(observeRequests(nil, false, observation{}, progressDeadlines(Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		began := time.Now()
		http.ServeFile(w, r, big)
		ended <- time.Since(began)
	})))))
	// twenty of the reader's pauses: a factor of four was not enough on a
	// busy machine
	const timeout, pause = 2 * time.Second, 100 * time.Millisecond
	srv.Config.WriteTimeout = timeout
	srv.Start()
	defer srv.Close()
	dial := func() net.Conn {
		conn, err := net.Dial("tcp", strings.TrimPrefix(srv.URL, "http://"))
		if err != nil {
			t.Fatal(err)
		}
		io.WriteString(conn, "GET /big.bin HTTP/1.1\r\nHost: app.test\r\n\r\n")
		return conn
	}
	// stopped: a few bytes read, then nothing
	stalled := dial()
	defer stalled.Close()
	io.ReadFull(stalled, make([]byte, 4096))
	select {
	case took := <-ended:
		// a timeout from the last piece the system took, and it takes pieces
		// for a while into a send queue it goes on growing: 7.2 and 7.6 s
		// in all on Windows Server, 2 on Windows 11
		if took > timeout+10*time.Second {
			t.Errorf("the stalled download was held %s", took)
		}
	case <-time.After(timeout + 15*time.Second):
		t.Fatal("a reader that stopped holds its download past the write timeout")
	}
	// slow: 32 KiB and a pause far shorter than the timeout, for three
	// timeouts, then the rest. That is 640 KiB a timeout: less than the
	// third of the send queue Linux waits for before it wakes a writer
	// (870 KiB of the 2.6 MB measured), so a piece that is not offered again
	// waits past its timeout there - and more than a piece by twenty times
	for attempt := 1; ; attempt++ {
		total, longest, took := readSlowly(dial(), size, 32<<10, pause, 3*timeout)
		if total >= size {
			if took < 2*timeout {
				t.Errorf("the slow download took %s, less than two timeouts: the pause did not bite", took)
			}
			return
		}
		if longest < timeout/2 {
			t.Fatalf("the slow download was cut at %d of %d bytes after %s, and the reader never paused longer than %s", total, size, took, longest)
		}
		if attempt == 3 {
			t.Fatalf("the reader paused %s against a write timeout of %s, three times: this machine starves the test, and the cut says nothing of the server", longest, timeout)
		}
		t.Logf("the reader paused %s against a write timeout of %s (the machine did not run the test): cut at %d bytes, trying again", longest, timeout, total)
	}
}

// readSlowly reads a response to its end, a few bytes and a pause at a
// time for the time given, and says how many bytes came, the longest pause
// of its own - a read that returned to the next one asked, the sleep and
// whatever the machine added to it - and how long it all took
func readSlowly(conn net.Conn, size int64, few int, pause, slowFor time.Duration) (total int64, longest, took time.Duration) {
	defer conn.Close()
	began := time.Now()
	piece := make([]byte, 1<<20)
	conn.SetReadDeadline(began.Add(2 * time.Minute))
	last := began
	slow := true
	for total < size {
		into := piece
		if slow {
			into = piece[:few]
		}
		// the reader's own pause: from a read that returned to the next
		// one asked. What it then waits for is the server's time
		longest = max(longest, time.Since(last))
		n, err := io.ReadAtLeast(conn, into, 1)
		now := time.Now()
		last = now
		total += int64(n)
		if err != nil {
			break
		}
		if slow = now.Sub(began) < slowFor; slow {
			time.Sleep(pause)
		}
	}
	return total, longest, time.Since(began)
}

// the gzip writer's decision is not changed by the ReadFrom it gained: an
// io.Copy of something compressible is compressed as it was
func TestACopyIsStillCompressed(t *testing.T) {
	text := strings.Repeat("the same line again and again\n", 2000)
	srv := httptest.NewServer(Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		io.Copy(w, struct{ io.Reader }{strings.NewReader(text)})
	})))
	defer srv.Close()
	r, _ := http.NewRequest("GET", srv.URL, nil)
	r.Header.Set("Accept-Encoding", "gzip")
	res, err := http.DefaultTransport.RoundTrip(r)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.Header.Get("Content-Encoding") != "gzip" {
		t.Fatalf("not compressed: %v", res.Header)
	}
	zr, err := gzip.NewReader(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	plain, _ := io.ReadAll(zr)
	if string(plain) != text {
		t.Errorf("%d bytes after gunzip, want %d", len(plain), len(text))
	}
}

// an empty source through ReadFrom commits nothing, as a copy that never
// reached Write committed nothing: the recovery still answers a panic
func TestAnEmptyCopyLeavesTheResponseUncommitted(t *testing.T) {
	rec := httptest.NewRecorder()
	captureLog(t, func() {
		Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			io.Copy(w, struct{ io.Reader }{strings.NewReader("")})
			panic("after an empty copy")
		})).ServeHTTP(rec, httptest.NewRequest("GET", "/", nil))
	})
	if rec.Code != http.StatusInternalServerError {
		t.Errorf("answered %d, want the recovery's 500", rec.Code)
	}
}

// a reader that takes a little in every window is not one that keeps
// reading: a piece that waits is offered to the kernel again every tick, and
// it is still cut when a write timeout ends with the piece not taken. A KiB
// every 50 ms is an eighth of a piece a timeout
func TestAReaderThatTricklesIsCutOnTheKernelPath(t *testing.T) {
	big := filepath.Join(t.TempDir(), "big.bin")
	f, err := os.Create(big)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Truncate(64 << 20); err != nil {
		t.Fatal(err)
	}
	f.Close()
	ended := make(chan time.Duration, 1)
	srv := httptest.NewUnstartedServer(observeRequests(nil, false, observation{}, progressDeadlines(Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		began := time.Now()
		http.ServeFile(w, r, big)
		ended <- time.Since(began)
	})))))
	srv.Config.WriteTimeout = 400 * time.Millisecond
	srv.Start()
	defer srv.Close()
	conn, err := net.Dial("tcp", strings.TrimPrefix(srv.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	io.WriteString(conn, "GET /big.bin HTTP/1.1\r\nHost: app.test\r\n\r\n")
	var total atomic.Int64
	go func() {
		piece := make([]byte, 1024)
		for {
			n, err := conn.Read(piece)
			total.Add(int64(n))
			if err != nil {
				return
			}
			time.Sleep(50 * time.Millisecond)
		}
	}()
	select {
	case took := <-ended:
		if took > 5*time.Second {
			t.Errorf("the trickling download was held %s", took)
		}
		if took < srv.Config.WriteTimeout {
			t.Errorf("the download ended after %s, before one write timeout: the reader was not waited for", took)
		}
	case <-time.After(15 * time.Second):
		t.Fatalf("a reader that takes a KiB every 50 ms holds its download: %d bytes so far", total.Load())
	}
}

func TestAPieceThatWaitsIsOfferedAgainBetweenTenMillisecondsAndAQuarterSecond(t *testing.T) {
	for timeout, want := range map[time.Duration]time.Duration{
		time.Minute:            250 * time.Millisecond,
		400 * time.Millisecond: 25 * time.Millisecond,
		20 * time.Millisecond:  10 * time.Millisecond,
	} {
		if got := progressTick(timeout); got != want {
			t.Errorf("a write timeout of %s: a tick of %s, want %s", timeout, got, want)
		}
	}
}

// tookAndFailed is a writer underneath that behaves as net's does when the
// deadline is over before the piece is offered: it reads from the file what
// it then does not write, and says the deadline ended
type tookAndFailed struct {
	out   bytes.Buffer
	calls int
}

func (w *tookAndFailed) ReadFrom(src io.Reader) (int64, error) {
	w.calls++
	switch w.calls {
	case 1: // everything read, nothing written, after the wait of a tick
		io.Copy(io.Discard, src)
		time.Sleep(progressTick(time.Minute) + 10*time.Millisecond)
		return 0, os.ErrDeadlineExceeded
	case 2: // a part written, the rest read and lost
		n, _ := io.CopyN(&w.out, src, 1000)
		io.Copy(io.Discard, src)
		return n, os.ErrDeadlineExceeded
	}
	return io.Copy(&w.out, src)
}

// a piece offered again starts where the bytes that really went end: what
// the writer underneath read from the file and did not send is not skipped
func TestAPieceOfferedAgainSkipsNoByteOfTheFile(t *testing.T) {
	defer func(was bool) { pieceIsOfferedAgain = was }(pieceIsOfferedAgain)
	pieceIsOfferedAgain = true
	content := make([]byte, 3*progressPiece)
	for i := range content {
		content[i] = byte(i*31 + i>>9)
	}
	name := filepath.Join(t.TempDir(), "piece.bin")
	if err := os.WriteFile(name, content, 0o600); err != nil {
		t.Fatal(err)
	}
	file, err := os.Open(name)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	const from = progressPiece + 123
	if _, err := file.Seek(from, io.SeekStart); err != nil {
		t.Fatal(err)
	}
	p := &progressWriter{rc: http.NewResponseController(httptest.NewRecorder()), timeout: time.Minute, kernelPiece: true, sendfile: true, length: true}
	below := &tookAndFailed{}
	n, err := p.sendPiece(below, file, progressPiece)
	if err != nil || n != progressPiece {
		t.Fatalf("the piece: %d bytes, %v", n, err)
	}
	if below.calls != 3 {
		t.Errorf("offered %d times, want 3", below.calls)
	}
	if !bytes.Equal(below.out.Bytes(), content[from:from+progressPiece]) {
		t.Errorf("the bytes that went are not the piece of the file: %d bytes, the first difference at %d", below.out.Len(), firstDifference(below.out.Bytes(), content[from:from+progressPiece]))
	}
	if at, _ := file.Seek(0, io.SeekCurrent); at != from+progressPiece {
		t.Errorf("the file is left at %d, want %d", at, from+progressPiece)
	}
}

func firstDifference(a, b []byte) int {
	for i := 0; i < len(a) && i < len(b); i++ {
		if a[i] != b[i] {
			return i
		}
	}
	return min(len(a), len(b))
}

// pieceClock is a response writer that keeps the write deadline it is
// given, for a writer underneath that behaves as net's does with it
type pieceClock struct {
	*httptest.ResponseRecorder
	deadline time.Time
	stall    time.Duration // the process does not run for this long, once, after the deadline is set
}

func (d *pieceClock) SetWriteDeadline(at time.Time) error {
	d.deadline = at
	if d.stall > 0 {
		time.Sleep(d.stall)
		d.stall = 0
	}
	return nil
}

// lateWriter reads from the file and writes nothing when the deadline is
// already over as the piece is offered, which is what net does, and sends
// the piece otherwise
type lateWriter struct {
	clock *pieceClock
	out   bytes.Buffer
	never bool
}

func (w *lateWriter) ReadFrom(src io.Reader) (int64, error) {
	if w.never || !time.Now().Before(w.clock.deadline) {
		io.Copy(io.Discard, src)
		return 0, os.ErrDeadlineExceeded
	}
	return io.Copy(&w.out, src)
}

func pieceOfAFile(t *testing.T) (*os.File, []byte) {
	t.Helper()
	content := make([]byte, 3*progressPiece)
	for i := range content {
		content[i] = byte(i*31 + i>>9)
	}
	name := filepath.Join(t.TempDir(), "piece.bin")
	if err := os.WriteFile(name, content, 0o600); err != nil {
		t.Fatal(err)
	}
	file, err := os.Open(name)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { file.Close() })
	return file, content
}

// a server that did not run for longer than what was left of a piece's
// window still offers the piece once, on a deadline of its own: the clock
// alone cuts nobody
func TestAPieceIsNotCutByTheClockAlone(t *testing.T) {
	defer func(was bool) { pieceIsOfferedAgain = was }(pieceIsOfferedAgain)
	pieceIsOfferedAgain = true
	file, content := pieceOfAFile(t)
	// a stall longer than the whole window, between the deadline and the offer
	clock := &pieceClock{ResponseRecorder: httptest.NewRecorder(), stall: 100 * time.Millisecond}
	p := &progressWriter{rc: http.NewResponseController(clock), timeout: 40 * time.Millisecond, kernelPiece: true, sendfile: true, length: true}
	below := &lateWriter{clock: clock}
	n, err := p.sendPiece(below, file, progressPiece)
	if err != nil || n != progressPiece {
		t.Fatalf("the piece: %d bytes, %v - cut with no offer the kernel could take", n, err)
	}
	if !bytes.Equal(below.out.Bytes(), content[:progressPiece]) {
		t.Error("the bytes that went are not the piece of the file")
	}
}

// and when the piece is given up, the file is where the bytes that went end
func TestAPieceGivenUpLeavesTheFileWhereTheBytesEnd(t *testing.T) {
	defer func(was bool) { pieceIsOfferedAgain = was }(pieceIsOfferedAgain)
	pieceIsOfferedAgain = true
	file, _ := pieceOfAFile(t)
	const from = 777
	file.Seek(from, io.SeekStart)
	clock := &pieceClock{ResponseRecorder: httptest.NewRecorder()}
	p := &progressWriter{rc: http.NewResponseController(clock), timeout: 30 * time.Millisecond, kernelPiece: true, sendfile: true, length: true}
	n, err := p.sendPiece(&lateWriter{clock: clock, never: true}, file, progressPiece)
	if n != 0 || !errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatalf("the piece: %d bytes, %v", n, err)
	}
	if at, _ := file.Seek(0, io.SeekCurrent); at != from {
		t.Errorf("the file is left at %d, want %d: the writer underneath read ahead and nothing put it back", at, from)
	}
}

// pausingDownload serves a file of 64 MiB through the deadlines of a
// server whose tick is a quarter second, and reads it with one pause longer
// than the tick and far shorter than the write timeout
const pausingSize = 64 << 20

func pausingServer(t *testing.T) (*httptest.Server, []byte) {
	t.Helper()
	content := make([]byte, pausingSize)
	for i := range content {
		content[i] = byte(i*31 + i>>11)
	}
	name := filepath.Join(t.TempDir(), "big.bin")
	if err := os.WriteFile(name, content, 0o600); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewUnstartedServer(observeRequests(nil, false, observation{}, progressDeadlines(Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/small" {
			io.WriteString(w, "small")
			return
		}
		http.ServeFile(w, r, name)
	})))))
	srv.Config.WriteTimeout = 4 * time.Second
	return srv, content
}

// readWithOnePause reads everything, stopping once for 600 ms after 4 MiB
func readWithOnePause(r io.Reader, during func()) ([]byte, error) {
	got := make([]byte, 0, pausingSize)
	head := make([]byte, 4<<20)
	n, err := io.ReadFull(r, head)
	got = append(got, head[:n]...)
	if err != nil {
		return got, err
	}
	time.Sleep(300 * time.Millisecond)
	if during != nil {
		during()
	}
	time.Sleep(300 * time.Millisecond)
	rest, err := io.ReadAll(r)
	return append(got, rest...), err
}

func wholeFile(t *testing.T, got []byte, err error, content []byte) {
	t.Helper()
	if err != nil || len(got) != len(content) {
		t.Fatalf("the download was cut at %d of %d bytes: %v", len(got), len(content), err)
	}
	if !bytes.Equal(got, content) {
		t.Fatalf("the bytes are not the file's: the first difference at %d", firstDifference(got, content))
	}
}

// Where no sendfile is underneath a write deadline that ends is the end of
// the response: over TLS the connection keeps the error, over HTTP/2 the
// stream is reset. A piece is offered again on plain HTTP/1.1 over TCP and
// nowhere else; everywhere else a reader has the whole write timeout, as it
// had - here it pauses for more than a tick and gets the whole file
func TestAReaderThatPausesOverTLSGetsTheWholeFile(t *testing.T) {
	defer func(was bool) { pieceIsOfferedAgain = was }(pieceIsOfferedAgain)
	pieceIsOfferedAgain = true
	srv, content := pausingServer(t)
	srv.TLS = &tls.Config{NextProtos: []string{"http/1.1"}}
	srv.StartTLS()
	defer srv.Close()
	res, err := srv.Client().Get(srv.URL + "/big.bin")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.ProtoMajor != 1 {
		t.Fatalf("spoken %s, want HTTP/1.1", res.Proto)
	}
	got, err := readWithOnePause(res.Body, nil)
	wholeFile(t, got, err, content)
}

func TestAReaderThatPausesOverHTTP2GetsTheWholeFile(t *testing.T) {
	defer func(was bool) { pieceIsOfferedAgain = was }(pieceIsOfferedAgain)
	pieceIsOfferedAgain = true
	srv, content := pausingServer(t)
	srv.EnableHTTP2 = true
	srv.StartTLS()
	defer srv.Close()
	client := srv.Client()
	res, err := client.Get(srv.URL + "/big.bin")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.ProtoMajor != 2 {
		t.Fatalf("spoken %s, want HTTP/2", res.Proto)
	}
	// another stream of the same connection, while the first waits
	small := func(when string) {
		reused := false
		ctx := httptrace.WithClientTrace(context.Background(), &httptrace.ClientTrace{GotConn: func(info httptrace.GotConnInfo) { reused = info.Reused }})
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/small", nil)
		other, err := client.Do(req)
		if err != nil {
			t.Errorf("another stream %s: %v", when, err)
			return
		}
		defer other.Body.Close()
		body, _ := io.ReadAll(other.Body)
		if string(body) != "small" || !reused {
			t.Errorf("another stream %s: %q, on the same connection: %v", when, body, reused)
		}
	}
	got, err := readWithOnePause(res.Body, func() { small("while the download waits") })
	wholeFile(t, got, err, content)
	small("after the download")
}

// a public listener on a unix socket - one handed by systemd - has no
// sendfile underneath either: net/http copies through its buffers there
func TestAReaderThatPausesOnAUnixSocketGetsTheWholeFile(t *testing.T) {
	defer func(was bool) { pieceIsOfferedAgain = was }(pieceIsOfferedAgain)
	pieceIsOfferedAgain = true
	dir, err := os.MkdirTemp("", "bg")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	ln, err := net.Listen("unix", filepath.Join(dir, "s"))
	if err != nil {
		t.Skipf("no unix socket here: %v", err)
	}
	srv, content := pausingServer(t)
	srv.Listener.Close()
	srv.Listener = ln
	srv.Start()
	defer srv.Close()
	conn, err := net.Dial("unix", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	io.WriteString(conn, "GET /big.bin HTTP/1.1\r\nHost: app.test\r\nConnection: close\r\n\r\n")
	reader := bufio.NewReader(conn)
	res, err := http.ReadResponse(reader, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	got, err := readWithOnePause(res.Body, nil)
	wholeFile(t, got, err, content)
}

// which requests have sendfile underneath
func TestSendfileIsUnderneathPlainHTTP1OverTCPAlone(t *testing.T) {
	request := func(local net.Addr, major int, secure bool) *http.Request {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.ProtoMajor = major
		if secure {
			r.TLS = &tls.ConnectionState{}
		} else {
			r.TLS = nil
		}
		if local != nil {
			r = r.WithContext(context.WithValue(r.Context(), http.LocalAddrContextKey, local))
		}
		return r
	}
	tcp, unix := &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 3000}, &net.UnixAddr{Name: "/run/borgo/public.sock", Net: "unix"}
	for _, c := range []struct {
		name string
		r    *http.Request
		want bool
	}{
		{"plain HTTP/1.1 over TCP", request(tcp, 1, false), true},
		{"HTTP/1.1 over TLS", request(tcp, 1, true), false},
		{"HTTP/2 over TLS", request(tcp, 2, true), false},
		{"HTTP/2 in clear text", request(tcp, 2, false), false},
		{"a unix socket", request(unix, 1, false), false},
		{"an address nobody gave", request(nil, 1, false), false},
		{"a HEAD, which has no body to send", func() *http.Request { r := request(tcp, 1, false); r.Method = http.MethodHead; return r }(), false},
	} {
		if got := sendfileUnderneath(c.r); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

// keptError is a writer underneath whose buffers keep the first error: it
// answers every offer at once with the deadline that ended long ago, as
// net/http's do when it copies a file instead of handing it to the kernel
type keptError struct{ offers int }

func (w *keptError) ReadFrom(src io.Reader) (int64, error) {
	w.offers++
	io.Copy(io.Discard, src)
	return 0, os.ErrDeadlineExceeded
}

// an offer that comes back with a deadline error before its own deadline,
// and nothing sent, did not wait in the kernel: asking again would be a
// loop with no wait in it, a core for a whole write timeout (seen: 3.89 s
// of CPU in 4.02 s). Whatever is underneath, the piece is given up there
func TestAnOfferThatDidNotWaitIsNotMadeAgain(t *testing.T) {
	defer func(was bool) { pieceIsOfferedAgain = was }(pieceIsOfferedAgain)
	pieceIsOfferedAgain = true
	file, _ := pieceOfAFile(t)
	clock := &pieceClock{ResponseRecorder: httptest.NewRecorder()}
	p := &progressWriter{rc: http.NewResponseController(clock), timeout: 2 * time.Second, kernelPiece: true, sendfile: true, length: true}
	below := &keptError{}
	began := time.Now()
	n, err := p.sendPiece(below, file, progressPiece)
	if n != 0 || !errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatalf("the piece: %d bytes, %v", n, err)
	}
	if below.offers > 2 {
		t.Errorf("the piece was offered %d times in %s to a writer that never waited: the loop spins", below.offers, time.Since(began))
	}
	if at, _ := file.Seek(0, io.SeekCurrent); at != 0 {
		t.Errorf("the file is left at %d", at)
	}
}

// net/http hands a file to the kernel only for a response with a declared
// length: without one it is chunked and copied through buffers that keep
// their first error. Which responses those are
func TestALengthIsDeclared(t *testing.T) {
	for _, c := range []struct {
		name   string
		header http.Header
		want   bool
	}{
		{"a length", http.Header{"Content-Length": {"67108864"}}, true},
		{"zero", http.Header{"Content-Length": {"0"}}, true},
		{"none: chunked", http.Header{"Content-Encoding": {"br"}}, false},
		{"one that is no number, which net/http drops", http.Header{"Content-Length": {"many"}}, false},
		{"a negative one", http.Header{"Content-Length": {"-1"}}, false},
		{"a length beside Transfer-Encoding, which net/http drops", http.Header{"Content-Length": {"10"}, "Transfer-Encoding": {"chunked"}}, false},
		{"two lengths", http.Header{"Content-Length": {"10", "10"}}, false},
	} {
		if got := lengthDeclared(c.header); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

// a file with no declared length on plain HTTP/1.1 - Content-Encoding set
// by the handler, the file sent with http.ServeContent - is not sent by the
// kernel: a reader that pauses for more than a tick gets the whole of it
func TestAReaderThatPausesOnAFileWithNoLengthGetsTheWholeFile(t *testing.T) {
	defer func(was bool) { pieceIsOfferedAgain = was }(pieceIsOfferedAgain)
	pieceIsOfferedAgain = true
	content := make([]byte, pausingSize)
	for i := range content {
		content[i] = byte(i*31 + i>>11)
	}
	name := filepath.Join(t.TempDir(), "big.br")
	if err := os.WriteFile(name, content, 0o600); err != nil {
		t.Fatal(err)
	}
	took := make(chan time.Duration, 1)
	srv := httptest.NewUnstartedServer(progressDeadlines(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		began := time.Now()
		defer func() { took <- time.Since(began) }()
		file, err := os.Open(name)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		defer file.Close()
		w.Header().Set("Content-Encoding", "br")
		w.Header().Set("Content-Type", "application/octet-stream")
		http.ServeContent(w, r, "", time.Time{}, file)
	})))
	srv.Config.WriteTimeout = 4 * time.Second
	srv.Start()
	defer srv.Close()
	res, err := srv.Client().Get(srv.URL + "/big")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.ContentLength != -1 {
		t.Fatalf("the response declares a length of %d: this is not the chunked case", res.ContentLength)
	}
	got, err := readWithOnePause(res.Body, nil)
	wholeFile(t, got, err, content)
	if d := <-took; d > 3*time.Second {
		t.Errorf("the handler took %s for a reader that paused 600 ms", d)
	}
}

// bytes written between two files wait in net/http's buffer and go out
// with the next piece: that piece has the whole timeout, not a tick
func TestAPieceAfterAWriteHasTheWholeTimeout(t *testing.T) {
	p := &progressWriter{ResponseWriter: httptest.NewRecorder(), rc: http.NewResponseController(httptest.NewRecorder()), timeout: time.Second, kernelPiece: true, sendfile: true, length: true, decided: true}
	p.Write([]byte("between two files"))
	if p.kernelPiece {
		t.Error("after a Write the next piece is still offered on a tick")
	}
}

// the reader's own pause is the time between a read that returned and the
// next one asked - not the time it waited for a server that sent nothing
func TestTheSlowReaderDoesNotCountTheServersSilenceAsItsOwnPause(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		conn.Write(make([]byte, 1000))
		time.Sleep(700 * time.Millisecond) // the server goes silent
		conn.Write(make([]byte, 1000))
	}()
	conn, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	total, longest, took := readSlowly(conn, 1<<20, 512, 10*time.Millisecond, time.Minute)
	if total != 2000 || took < 700*time.Millisecond {
		t.Fatalf("read %d bytes in %s", total, took)
	}
	if longest > 350*time.Millisecond {
		t.Errorf("the reader is said to have paused %s: that was the server's silence", longest)
	}
}

// noReadFrom is a connection that still says it is TCP and has no ReadFrom:
// a counting connection, a PROXY-protocol listener. net/http copies through
// its buffers there, and no sendfile is underneath
type noReadFrom struct{ net.Conn }

type noReadFromListener struct{ net.Listener }

func (l noReadFromListener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	return noReadFrom{c}, nil
}

func TestAConnectionWithNoReadFromHasNoSendfileUnderneath(t *testing.T) {
	defer func(was bool) { pieceIsOfferedAgain = was }(pieceIsOfferedAgain)
	pieceIsOfferedAgain = true
	srv, content := pausingServer(t)
	srv.Config.WriteTimeout = 2 * time.Second
	srv.Config.ConnContext = keepPublicConn
	srv.Listener = noReadFromListener{srv.Listener}
	srv.Start()
	defer srv.Close()
	res, err := srv.Client().Get(srv.URL + "/big.bin")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	got, err := readWithOnePause(res.Body, nil)
	wholeFile(t, got, err, content)
}

// A handler that sends two sources and looks at neither error: when the
// first is given up at its timeout nothing more goes out - what arrives is
// a prefix of what was meant, never the later bytes after a hole - and the
// client can tell the response is broken, whatever the framing
func TestAfterAPieceIsGivenUpNothingMoreIsSent(t *testing.T) {
	const size, first, tail = 32 << 20, 24 << 20, 8 << 20
	content := make([]byte, size)
	for i := range content {
		content[i] = byte(i*31 + i>>11)
	}
	name := filepath.Join(t.TempDir(), "two.bin")
	if err := os.WriteFile(name, content, 0o600); err != nil {
		t.Fatal(err)
	}
	twoSources := func(length bool) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			file, err := os.Open(name)
			if err != nil {
				return
			}
			defer file.Close()
			w.Header().Set("Content-Type", "application/octet-stream")
			if length {
				w.Header().Set("Content-Length", fmt.Sprint(size))
			} else {
				w.Header().Set("Content-Encoding", "identity") // the gzip writer steps aside
			}
			io.CopyN(w, file, first) // the error is not looked at
			file.Seek(size-tail, io.SeekStart)
			io.CopyN(w, file, tail)
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
		})
	}
	for _, c := range []struct {
		name, proto string
		handler     http.Handler
	}{
		{"HTTP/1.1 with a length", "HTTP/1.1", progressDeadlines(twoSources(true))},
		{"HTTP/1.1 chunked", "HTTP/1.1", progressDeadlines(twoSources(false))},
		{"HTTP/1.0 with no length", "HTTP/1.0", progressDeadlines(twoSources(false))},
		{"HTTP/1.1 with a length, through the gzip writer", "HTTP/1.1", progressDeadlines(Middleware(twoSources(true)))},
		{"HTTP/1.0 with no length, through the gzip writer", "HTTP/1.0", progressDeadlines(Middleware(twoSources(false)))},
	} {
		t.Run(c.name, func(t *testing.T) {
			srv := httptest.NewUnstartedServer(c.handler)
			srv.Config.WriteTimeout = 500 * time.Millisecond
			srv.Config.ConnContext = keepPublicConn
			srv.Start()
			defer srv.Close()
			conn, err := net.Dial("tcp", strings.TrimPrefix(srv.URL, "http://"))
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			io.WriteString(conn, "GET /two.bin "+c.proto+"\r\nHost: app.test\r\n\r\n")
			res, err := http.ReadResponse(bufio.NewReader(conn), nil)
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			time.Sleep(1500 * time.Millisecond) // three write timeouts: the first source is given up
			conn.SetReadDeadline(time.Now().Add(20 * time.Second))
			got, err := io.ReadAll(res.Body)
			if len(got) >= size {
				t.Fatalf("the whole body came: the reader did not stall the server on this machine")
			}
			if len(got) > first || !bytes.Equal(got, content[:len(got)]) {
				t.Errorf("%d bytes came and they are not the start of the file: the first difference at %d - later bytes after a hole", len(got), firstDifference(got, content))
			}
			if err == nil {
				t.Errorf("the client read %d of %d bytes and no error: a body that ended, with nothing to say it is broken", len(got), size)
			} else {
				t.Logf("the client sees: %d bytes, then %v", len(got), err)
			}
		})
	}
}

// The reset is for a body that was cut. An HTTP/1.0 response with no length
// that ends well is closed in order and arrives whole - its last bytes too,
// which net/http still held when the handler returned - and a write the
// handler had no right to (a body on a 304) leaves the connection as it was
func TestAnHTTP10ResponseThatEndsWellIsNotReset(t *testing.T) {
	body := bytes.Repeat([]byte("0123456789abcdef"), 5000) // 80 kB, not a multiple of a buffer
	srv := httptest.NewUnstartedServer(progressDeadlines(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/unchanged" {
			w.WriteHeader(http.StatusNotModified)
			w.Write([]byte("no body here"))
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Write(body[:70000])
		w.Write(body[70000:])
	})))
	srv.Config.WriteTimeout = 2 * time.Second
	srv.Config.ConnContext = keepPublicConn
	srv.Start()
	defer srv.Close()
	for i := 0; i < 20; i++ {
		for _, path := range []string{"/file", "/unchanged"} {
			conn, err := net.Dial("tcp", strings.TrimPrefix(srv.URL, "http://"))
			if err != nil {
				t.Fatal(err)
			}
			io.WriteString(conn, "GET "+path+" HTTP/1.0\r\nHost: app.test\r\n\r\n")
			time.Sleep(20 * time.Millisecond) // the server has closed before the client reads
			conn.SetReadDeadline(time.Now().Add(10 * time.Second))
			res, err := http.ReadResponse(bufio.NewReader(conn), nil)
			if err != nil {
				conn.Close()
				t.Fatalf("%s: %v", path, err)
			}
			got, err := io.ReadAll(res.Body)
			conn.Close()
			if path == "/file" && (err != nil || !bytes.Equal(got, body)) {
				t.Fatalf("%d of %d bytes, %v", len(got), len(body), err)
			}
			if path == "/unchanged" && (err != nil || res.StatusCode != http.StatusNotModified) {
				t.Fatalf("the 304 came as %d, %v", res.StatusCode, err)
			}
		}
	}
}

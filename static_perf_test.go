package borgo

import (
	"bytes"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

// sinkWriter is the connection's writer at its cheapest: a header map,
// and bytes that go nowhere
type sinkWriter struct {
	h      http.Header
	status int
	n      int64
	writes int
	// the largest single Write, to see what the copy hands down at a time
	largest int
}

func (d *sinkWriter) Header() http.Header { return d.h }
func (d *sinkWriter) WriteHeader(code int) {
	if d.status == 0 {
		d.status = code
	}
}
func (d *sinkWriter) Write(p []byte) (int, error) {
	if d.status == 0 {
		d.status = 200
	}
	d.n += int64(len(p))
	d.writes++
	if len(p) > d.largest {
		d.largest = len(p)
	}
	return len(p), nil
}

// chainWriter stands for the front's wrappers around the connection's
// writer (statusWriter, securedWriter, progressWriter): each embeds an
// http.ResponseWriter and so hides the io.ReaderFrom of the one below
type chainWriter struct{ http.ResponseWriter }

// a public/ the bench app's shape: a hashed output the build vouched for, and
// a 31 kB file it did not (the bench's /static/payload.json)
func benchPublic(b *testing.B) *assetIndex {
	b.Helper()
	dir := b.TempDir()
	root := filepath.Join(dir, "public")
	os.MkdirAll(filepath.Join(root, "assets"), 0o755)
	os.MkdirAll(filepath.Join(root, "static"), 0o755)
	body := []byte(strings.Repeat(`{"id":1,"name":"item","tags":["a","b"]},`, 800))[:31600]
	os.WriteFile(filepath.Join(root, "assets", "app-abc12345.js"), body, 0o644)
	os.WriteFile(filepath.Join(root, "static", "payload.json"), body, 0o644)
	outputs := buildOutputs{
		dir:   filepath.ToSlash(filepath.Join(root, "assets")),
		sizes: map[string]int64{"app-abc12345.js": int64(len(body))},
	}
	return newAssetIndex(root, outputs, false)
}

func benchStatic(b *testing.B, url string) {
	ix := benchPublic(b)
	r := httptest.NewRequest("GET", url, nil)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		d := &sinkWriter{h: http.Header{}}
		if !ix.tryServe(chainWriter{d}, r) || d.status != 200 || d.n != 31600 {
			b.Fatalf("served %d, %d bytes", d.status, d.n)
		}
	}
}

// a hashed output of the build, held in memory since 1.0
func BenchmarkStaticVouched31kB(b *testing.B) { benchStatic(b, "/assets/app-abc12345.js") }

// a file of public/ the build did not write
func BenchmarkStaticUnvouched31kB(b *testing.B) { benchStatic(b, "/static/payload.json") }

// the same two with a stat on every request, as on Linux: statWindow
func BenchmarkStaticVouched31kBStatEach(b *testing.B) {
	was := statWindow
	statWindow = 0
	defer func() { statWindow = was }()
	benchStatic(b, "/assets/app-abc12345.js")
}

func BenchmarkStaticUnvouched31kBStatEach(b *testing.B) {
	was := statWindow
	statWindow = 0
	defer func() { statWindow = was }()
	benchStatic(b, "/static/payload.json")
}

// with the window of a stat set for one test
func withStatWindow(t *testing.T, d time.Duration) {
	t.Helper()
	was := statWindow
	statWindow = d
	t.Cleanup(func() { statWindow = was })
}

// A file of public/ the build did not write was opened, read and closed on
// every request: 7k req/s against 26.8k from memory in the spike that made
// the index. It is held now, after the build's outputs and under the same
// budget, a file at most a megabyte, and served exactly as before: no-cache,
// the same tag, the same bytes.
func TestStaticHoldsWhatTheBuildDidNotWrite(t *testing.T) {
	withStatWindow(t, 0)
	root, outputs := publicTree(t)
	big := filepath.Join(root, "video.mp4")
	os.WriteFile(big, make([]byte, unvouchedFileCap+1), 0o644)
	ix := newAssetIndex(root, outputs, false)

	style := ix.lookup("/assets/style.css")
	if style == nil || style.identity.data == nil || style.identity.pinnedOK {
		t.Fatal("a file the build did not write was not held, or was pinned")
	}
	if v := ix.lookup("/video.mp4"); v == nil || v.identity.data != nil {
		t.Error("a file over the cap was read into memory")
	}
	// the bytes held are the ones served, with the policy of a file on disk
	w, _ := get(t, ix, "/assets/style.css")
	if w.Code != 200 || w.Body.String() != "body{margin:0}" || w.Header().Get("Cache-Control") != "no-cache" {
		t.Errorf("held file served %d %q %q", w.Code, w.Body.String(), w.Header().Get("Cache-Control"))
	}
	// and the same answer the disk gave before: one built without holding
	// it is the reference
	was := unvouchedFileCap
	unvouchedFileCap = 0
	disk := newAssetIndex(root, outputs, false)
	unvouchedFileCap = was
	if disk.lookup("/assets/style.css").identity.data != nil {
		t.Fatal("the reference index held the file")
	}
	for _, enc := range []string{"", "gzip", "br"} {
		a, _ := get(t, ix, "/assets/style.css", "Accept-Encoding", enc)
		b, _ := get(t, disk, "/assets/style.css", "Accept-Encoding", enc)
		if a.Code != b.Code || a.Body.String() != b.Body.String() || fmt.Sprint(a.Header()) != fmt.Sprint(b.Header()) {
			t.Errorf("%q: held answered %d %v, the disk %d %v", enc, a.Code, a.Header(), b.Code, b.Header())
		}
	}
	// replaced in place with the same length: the new bytes, as for an
	// output of the build (TestStaticServesAReplacedFileNotTheBootCopy)
	p := filepath.Join(root, "assets", "style.css")
	os.WriteFile(p, []byte("body{margin:1}"), 0o644)
	later := time.Now().Add(2 * time.Second)
	os.Chtimes(p, later, later)
	if w, _ := get(t, ix, "/assets/style.css"); w.Body.String() != "body{margin:1}" {
		t.Errorf("a replaced file was served from the copy held: %q", w.Body.String())
	}
	// deleted: a 404, not the copy held
	os.Remove(p)
	if w, _ := get(t, ix, "/assets/style.css"); w.Code != 404 {
		t.Errorf("a deleted file answered %d", w.Code)
	}
}

// what the build wrote is held first: a file it did not write never takes
// the place of one of its outputs in the budget
func TestStaticHoldsTheBuildsOutputsFirst(t *testing.T) {
	root, outputs := publicTree(t)
	was := memoryBudget
	t.Cleanup(func() { memoryBudget = was })
	memoryBudget = outputs.sizes["app-abc12345.js"] + outputs.sizes["app-abc12345.js.gz"] + outputs.sizes["app-abc12345.js.br"]
	ix := newAssetIndex(root, outputs, false)
	app := ix.lookup("/assets/app-abc12345.js")
	if app.identity.data == nil || app.variants[0].data == nil || app.variants[1].data == nil {
		t.Fatal("an output of the build was left on disk")
	}
	if ix.lookup("/assets/style.css").identity.data != nil || ix.lookup("/docs/readme.txt").identity.data != nil {
		t.Error("a file the build did not write went past the budget")
	}
}

// Inside the window, the copy held is what a stat would have found the last
// time it looked: a file replaced or deleted is seen at most the window
// late, and what is sent is always the copy's own bytes, length and tag
// together. A stat that finds the file changed is not remembered.
func TestStaticStatWindow(t *testing.T) {
	withStatWindow(t, time.Hour)
	root, outputs := publicTree(t)
	ix := newAssetIndex(root, outputs, false)
	const url = "/assets/app-abc12345.js"
	first, _ := get(t, ix, url)
	held := ix.lookup(url).identity.held

	p := filepath.Join(root, "assets", "app-abc12345.js")
	os.WriteFile(p, []byte("replaced"), 0o644)
	w, _ := get(t, ix, url)
	if w.Body.String() != first.Body.String() || w.Header().Get("ETag") != first.Header().Get("ETag") ||
		w.Header().Get("Cache-Control") != immutable {
		t.Fatalf("inside the window the answer moved: %q %q", w.Header().Get("ETag"), w.Header().Get("Cache-Control"))
	}
	// the window passing: the file as it is now, and from then on
	held.at.Store(-int64(2 * time.Hour))
	for i := 0; i < 2; i++ {
		w, _ = get(t, ix, url)
		if w.Body.String() != "replaced" || w.Header().Get("Cache-Control") != "no-cache" {
			t.Fatalf("request %d past the window: %q %q", i, w.Body.String(), w.Header().Get("Cache-Control"))
		}
	}
	if held.at.Load() != 0 {
		t.Error("a stat that found the file changed was remembered")
	}

	// a delete inside the window answers the copy, then a 404
	ix = newAssetIndex(root, outputs, false)
	get(t, ix, "/docs/readme.txt")
	os.Remove(filepath.Join(root, "docs", "readme.txt"))
	if w, _ := get(t, ix, "/docs/readme.txt"); w.Code != 200 || w.Body.String() != "hello" {
		t.Errorf("inside the window a deleted file answered %d %q", w.Code, w.Body.String())
	}
	ix.lookup("/docs/readme.txt").identity.held.at.Store(-int64(2 * time.Hour))
	if w, _ := get(t, ix, "/docs/readme.txt"); w.Code != 404 {
		t.Errorf("past the window a deleted file answered %d", w.Code)
	}
}

// the window is Windows', where a stat is the cost; elsewhere every request
// still asks the disk
func TestStaticStatWindowIsWindowsOnly(t *testing.T) {
	if got := defaultStatWindow(); (runtime.GOOS == "windows") != (got > 0) {
		t.Errorf("window %v on %s", got, runtime.GOOS)
	}
}

// The front's wrappers hide the connection's io.ReaderFrom, and io.Copy
// then allocated a buffer the size of the file, up to 32 KiB, per response.
// The body goes down through a pooled buffer instead, in Writes of at most
// 32 KiB, every one through the wrappers' own Write (the write deadline moves
// on each), and the same bytes.
func TestStaticCopiesThroughAPooledBuffer(t *testing.T) {
	withStatWindow(t, 0)
	root, outputs := publicTree(t)
	body := bytes.Repeat([]byte("0123456789abcdef"), 6400) // 100 kB
	os.WriteFile(filepath.Join(root, "big.txt"), body, 0o644)
	ix := newAssetIndex(root, outputs, false)
	for _, url := range []string{"/big.txt", "/assets/app-abc12345.js"} {
		d := &sinkWriter{h: http.Header{}}
		ix.tryServe(chainWriter{d}, httptest.NewRequest("GET", url, nil))
		if d.status != 200 || d.largest > proxyBufferSize || (url == "/big.txt" && (d.n != int64(len(body)) || d.writes < 4)) {
			t.Errorf("%s: %d, %d bytes in %d writes, largest %d", url, d.status, d.n, d.writes, d.largest)
		}
	}
	// the race detector empties sync.Pool at random, on purpose: what is
	// pooled is then allocated, and the count below says nothing
	if raceEnabled {
		return
	}
	r := httptest.NewRequest("GET", "/assets/app-abc12345.js", nil)
	allocs := testing.AllocsPerRun(50, func() {
		ix.tryServe(chainWriter{&sinkWriter{h: http.Header{}}}, r)
	})
	// the 32 KiB buffer was one of them, and the most of the bytes
	var m1, m2 runtime.MemStats
	runtime.ReadMemStats(&m1)
	for i := 0; i < 50; i++ {
		ix.tryServe(chainWriter{&sinkWriter{h: http.Header{}}}, r)
	}
	runtime.ReadMemStats(&m2)
	if perReq := (m2.TotalAlloc - m1.TotalAlloc) / 50; perReq > 8<<10 {
		t.Errorf("a file from memory allocated %d bytes per request (%v allocations)", perReq, allocs)
	}
}

// A held file whose permissions change keeps its length and its mtime: chmod
// moves only the ctime. The copy held went on answering for a file the server
// could no longer read. The mode is part of what the bytes held are checked
// against, so the request goes to the disk, which refuses it.
func TestStaticAHeldFileWhoseModeChangedIsNotServedFromMemory(t *testing.T) {
	withStatWindow(t, 0)
	root, outputs := publicTree(t)
	ix := newAssetIndex(root, outputs, false)
	const url = "/docs/readme.txt"
	held := ix.lookup(url).identity
	if held.data == nil {
		t.Fatal("the fixture's file was not held, so this test proves nothing")
	}
	p := filepath.Join(root, "docs", "readme.txt")
	mode := os.FileMode(0)
	if runtime.GOOS == "windows" {
		// the one permission Windows keeps in the mode: read-only
		mode = 0o444
	}
	if err := os.Chmod(p, mode); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(p, 0o644) })
	st, err := os.Stat(p)
	if err != nil {
		t.Fatal(err)
	}
	if held.holds(st) {
		t.Fatalf("a file whose mode went from %v to %v still matched the copy held", held.mode, st.Mode())
	}
	if runtime.GOOS != "windows" {
		if f, err := os.Open(p); err == nil {
			f.Close()
			t.Skip("this user reads a file of mode 000 (root): the refusal cannot be seen")
		}
		if w, _ := get(t, ix, url); w.Code != 404 {
			t.Errorf("a file the server can no longer read answered %d %q", w.Code, w.Body.String())
		}
	}
}

// A symlink indexed at boot was judged on its target then. Retargeted
// later - outside public/, or at a hidden file - the disk fallback opened
// whatever it pointed at. The name is judged again when the disk is read.
func TestStaticAnIndexedSymlinkRetargetedOutsideIsRefused(t *testing.T) {
	withStatWindow(t, 0)
	root, outputs := publicTree(t)
	outside := filepath.Join(filepath.Dir(root), "secret.txt")
	os.WriteFile(outside, []byte("the secret, longer than the file"), 0o644)
	os.WriteFile(filepath.Join(root, "inside.txt"), []byte("inside"), 0o644)
	big := filepath.Join(root, "big.txt")
	os.WriteFile(big, bytes.Repeat([]byte("b"), int(unvouchedFileCap)+1), 0o644)
	for _, link := range []string{"link.txt", "biglink.txt"} {
		target := "inside.txt"
		if link == "biglink.txt" {
			target = "big.txt"
		}
		if err := os.Symlink(target, filepath.Join(root, link)); err != nil {
			t.Skipf("no symlinks here: %v", err)
		}
	}
	ix := newAssetIndex(root, outputs, false)
	if ix.lookup("/link.txt") == nil || ix.lookup("/biglink.txt") == nil {
		t.Fatal("the symlinks were not indexed")
	}
	if w, _ := get(t, ix, "/link.txt"); w.Body.String() != "inside" {
		t.Fatalf("the link inside answered %q", w.Body.String())
	}
	for _, link := range []string{"link.txt", "biglink.txt"} {
		for _, target := range []string{outside, filepath.Join(root, ".env")} {
			p := filepath.Join(root, link)
			os.Remove(p)
			if err := os.Symlink(target, p); err != nil {
				t.Fatal(err)
			}
			w, _ := get(t, ix, "/"+link)
			if w.Code != 404 || strings.Contains(w.Body.String(), "secret") || strings.Contains(w.Body.String(), "SECRET") {
				t.Errorf("/%s retargeted at %s answered %d %q", link, filepath.Base(target), w.Code, w.Body.String())
			}
		}
	}
}

// a chunk of the build as a browser asks for it: the brotli sibling, held in
// memory, and the 304 of a visitor who has it already
func benchStaticBrowser(b *testing.B, revalidate bool) {
	root := b.TempDir()
	assets := filepath.Join(root, "assets")
	os.MkdirAll(assets, 0o755)
	os.WriteFile(filepath.Join(assets, "app-abc12345.js"), bytes.Repeat([]byte("x"), 31600), 0o644)
	os.WriteFile(filepath.Join(assets, "app-abc12345.js.br"), bytes.Repeat([]byte("y"), 8200), 0o644)
	os.WriteFile(filepath.Join(assets, "app-abc12345.js.gz"), bytes.Repeat([]byte("z"), 9200), 0o644)
	ix := newAssetIndex(root, buildOutputs{dir: filepath.ToSlash(assets), sizes: map[string]int64{
		"app-abc12345.js": 31600, "app-abc12345.js.br": 8200, "app-abc12345.js.gz": 9200}}, false)
	r := httptest.NewRequest("GET", "/assets/app-abc12345.js", nil)
	r.Header.Set("Accept-Encoding", "gzip, deflate, br, zstd")
	want := 200
	if revalidate {
		w := httptest.NewRecorder()
		ix.tryServe(w, r)
		r.Header.Set("If-None-Match", w.Header().Get("ETag"))
		want = 304
	}
	b.ReportAllocs()
	for b.Loop() {
		d := &sinkWriter{h: http.Header{}}
		if !ix.tryServe(chainWriter{d}, r) || d.status != want {
			b.Fatalf("served %d", d.status)
		}
	}
}

func BenchmarkStaticBrotli(b *testing.B)      { benchStaticBrowser(b, false) }
func BenchmarkStaticNotModified(b *testing.B) { benchStaticBrowser(b, true) }

// pickEncodingByMap is pickEncoding as it was written before it walked the
// header in place
func pickEncodingByMap(acceptEncoding string, preferred []string) string {
	q := map[string]float64{}
	for _, part := range strings.Split(acceptEncoding, ",") {
		fields := strings.Split(strings.TrimSpace(part), ";")
		token := strings.ToLower(strings.TrimSpace(fields[0]))
		if token == "" {
			continue
		}
		quality := 1.0
		for _, param := range fields[1:] {
			key, value, _ := strings.Cut(strings.TrimSpace(param), "=")
			if strings.ToLower(strings.TrimSpace(key)) == "q" {
				if f, err := strconv.ParseFloat(strings.TrimSpace(value), 64); err == nil {
					quality = f
				} else {
					quality = 0
				}
			}
		}
		q[token] = quality
	}
	for _, enc := range preferred {
		quality, ok := q[enc]
		if !ok {
			quality, ok = q["*"]
		}
		if ok && quality > 0 {
			return enc
		}
	}
	return ""
}

func TestPickEncodingWalkedInPlaceDecidesAsBefore(t *testing.T) {
	names := []string{"", "gzip", "GZIP", " br ", "*", "Br", "identity", "zstd"}
	params := []string{"", ";", ";q", ";q=0", ";q=1", ";Q=0.5", "; q = 0", ";q=0.000", ";x=1;q=0", ";q=1;q=0", ";q=0;q=1", ";q=abc", ";q=NaN", ";q=-1"}
	preferences := [][]string{{"br", "gzip"}, {"gzip"}, {"br"}}
	check := func(header string) {
		for _, p := range preferences {
			if got, want := pickEncoding(header, p), pickEncodingByMap(header, p); got != want {
				t.Fatalf("%q of %v: %q, and by map %q", header, p, got, want)
			}
		}
	}
	for _, n := range names {
		for _, p := range params {
			check(n + p)
			for _, m := range names {
				for _, q := range params {
					check(n + p + ", " + m + q)
					check("gzip;q=0.1," + n + p + "," + m + q)
				}
			}
		}
	}
}

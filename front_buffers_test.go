package borgo

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"runtime"
	"strconv"
	"sync"
	"testing"
	"time"
)

func TestProxyCopyBuffersHandOutOneSizeAndParkNoOther(t *testing.T) {
	pool := &copyBuffers{}
	b := pool.Get()
	if len(b) != proxyBufferSize || cap(b) != proxyBufferSize {
		t.Fatalf("a buffer of %d bytes in %d, want %d", len(b), cap(b), proxyBufferSize)
	}
	pool.Put(b)
	// a slice that is not one of its own is not handed to the next response
	pool.Put(make([]byte, 10))
	pool.Put(nil)
	for range 4 {
		if got := pool.Get(); len(got) != proxyBufferSize {
			t.Fatalf("the pool handed out %d bytes after a foreign slice was put in it", len(got))
		}
	}
}

// pageOf is a document only its own path produces, larger than three
// buffers, so a buffer shared by two responses shows in either
func pageOf(path string) []byte {
	return bytes.Repeat([]byte("<p>"+path+"</p>\n"), (100<<10)/(len(path)+8))
}

var smallPage = pageOf("/page")[:2048]

func pagesRenderer() *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == routesPath {
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"boot":"1","routes":[]}`)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if r.URL.Query().Get("small") != "" {
			w.Write(smallPage)
			return
		}
		page := pageOf(r.URL.Path)
		// in parts, as a render streams
		for len(page) > 0 {
			n := min(len(page), 9000)
			w.Write(page[:n])
			http.NewResponseController(w).Flush()
			page = page[n:]
		}
	}))
}

// the copy buffer is pooled, and what a visitor is sent is still their page:
// many proxied documents at once, each read whole and compared
func TestProxiedPagesAtOnceEachArriveWhole(t *testing.T) {
	renderer := pagesRenderer()
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := httptest.NewServer(newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll}, u, testInternalKey, 5*time.Second))
	defer front.Close()

	var wg sync.WaitGroup
	errs := make(chan string, 16)
	for g := range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			path := "/visitor-" + strconv.Itoa(g)
			want := pageOf(path)
			for range 12 {
				res, err := http.Get(front.URL + path)
				if err != nil {
					errs <- err.Error()
					return
				}
				got, err := io.ReadAll(res.Body)
				res.Body.Close()
				if err != nil || res.StatusCode != 200 || !bytes.Equal(got, want) {
					errs <- fmt.Sprintf("%s: %d, %d bytes of %d, %v", path, res.StatusCode, len(got), len(want), err)
					return
				}
			}
		}()
	}
	wg.Wait()
	close(errs)
	for e := range errs {
		t.Error(e)
	}
}

// proxiedBytesPerRequest is what the process allocates to carry one small
// document from the render service to a client: front, renderer and client
// are all in this process, so the number is theirs together
func proxiedBytesPerRequest(tb testing.TB, requests int) uint64 {
	renderer := pagesRenderer()
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := httptest.NewServer(newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll}, u, testInternalKey, 5*time.Second))
	defer front.Close()
	get := func() {
		res, err := http.Get(front.URL + "/page?small=1")
		if err != nil {
			tb.Fatal(err)
		}
		io.Copy(io.Discard, res.Body)
		res.Body.Close()
	}
	// the connections, the policy table and the pool's first buffer
	for range 8 {
		get()
	}
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	for range requests {
		get()
	}
	runtime.ReadMemStats(&after)
	return (after.TotalAlloc - before.TotalAlloc) / uint64(requests)
}

// without a pool every proxied response allocated its own 32 KiB copy
// buffer, whatever the size of the document: the whole exchange - this
// test's client and renderer included - must now cost less than that one
// buffer did
func TestAProxiedPageDoesNotAllocateACopyBuffer(t *testing.T) {
	if raceEnabled {
		t.Skip("the race detector drops what a pool is handed, on purpose")
	}
	if per := proxiedBytesPerRequest(t, 400); per >= proxyBufferSize {
		t.Fatalf("a proxied 2 kB document allocated %d bytes, a copy buffer of %d among them", per, proxyBufferSize)
	}
}

func BenchmarkProxiedPage(b *testing.B) {
	renderer := pagesRenderer()
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	front := httptest.NewServer(newFrontHandler(apiUnderTest(), frontOptions{trusted: trustAll}, u, testInternalKey, 5*time.Second))
	defer front.Close()
	b.ReportAllocs()
	for b.Loop() {
		res, err := http.Get(front.URL + "/page?small=1")
		if err != nil {
			b.Fatal(err)
		}
		io.Copy(io.Discard, res.Body)
		res.Body.Close()
	}
}

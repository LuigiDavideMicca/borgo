package borgo

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

// a hit of a mirror on a page of 9 kB as its origin sends one
func benchMirrorHit(b *testing.B, dir string, header ...string) {
	page := strings.Repeat("<p>item</p>", 800)
	origin := func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Cache-Control", "public, max-age=0, s-maxage=31536000")
		h.Set("Content-Type", "text/html; charset=utf-8")
		h.Set("Content-Encoding", "gzip")
		h.Set("ETag", `W/"page"`)
		h.Set("Vary", "Accept-Encoding")
		for _, kv := range staticSecurity {
			h.Set(kv[0], kv[1])
		}
		w.Write([]byte(page))
	}
	m := mirrorOf(b, dir, origin)
	const accept = "gzip, deflate, br, zstd"
	askMirror(m, "/news", accept)
	if dir != "" {
		// as after a restart: the copy read back from its file
		m = mirrorOf(b, dir, origin)
	}
	r := httptest.NewRequest("GET", "/news", nil)
	r.Host = "www.example.com"
	r.Header.Set("Accept-Encoding", accept)
	for i := 0; i+1 < len(header); i += 2 {
		r.Header.Set(header[i], header[i+1])
	}
	b.ReportAllocs()
	for b.Loop() {
		d := &sinkWriter{h: http.Header{}}
		m.ServeHTTP(d, r)
		if d.h.Get(mirrorStateHeader) != mirrorHit {
			b.Fatal(d.h.Get(mirrorStateHeader))
		}
	}
}

func BenchmarkMirrorHit(b *testing.B)             { benchMirrorHit(b, "") }
func BenchmarkMirrorHitAfterRestart(b *testing.B) { benchMirrorHit(b, b.TempDir()) }
func BenchmarkMirrorNotModifiedAfterRestart(b *testing.B) {
	benchMirrorHit(b, b.TempDir(), "If-None-Match", `W/"page"`)
}

// one purge by path against a full store, under the lock every hit takes
func BenchmarkMirrorPurgePathOfAFullStore(b *testing.B) {
	match := mirrorPurgeMatch(purgeKindPath, "/blog/a-page-that-changed")
	targets := make([]string, mirrorEntriesMax)
	for i := range targets {
		targets[i] = "/blog/a-page-of-the-blog-" + strconv.Itoa(i) + "?page=2"
	}
	b.ReportAllocs()
	for b.Loop() {
		for _, target := range targets {
			if match(target, nil) {
				b.Fatal(target)
			}
		}
	}
}

package borgo

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// what a boot reads before it answers: a build of 300 chunks with their two
// siblings, and a page cache of 1,000 saved copies of 30 kB
func BenchmarkBootAssetIndex(b *testing.B) {
	root := b.TempDir()
	assets := filepath.Join(root, "assets")
	os.MkdirAll(assets, 0o755)
	outputs := buildOutputs{dir: filepath.ToSlash(assets), sizes: map[string]int64{}}
	for n := range 300 {
		for ext, size := range map[string]int{"": 30_000, ".br": 8_000, ".gz": 9_000} {
			name := fmt.Sprintf("chunk-%04d.js%s", n, ext)
			os.WriteFile(filepath.Join(assets, name), bytes.Repeat([]byte("x"), size), 0o644)
			outputs.sizes[name] = int64(size)
		}
	}
	b.ReportAllocs()
	for b.Loop() {
		if ix := newAssetIndex(root, outputs, false); len(ix.byURL) != 300 {
			b.Fatal(len(ix.byURL))
		}
	}
}

func savedPages(tb testing.TB, dir string, n, rows int) *isrPersist {
	tb.Helper()
	persist := &isrPersist{dir: dir, buildID: "b"}
	namer := &isr{persist: persist}
	var pages sync.WaitGroup
	room := make(chan struct{}, 16)
	for page := range n {
		room <- struct{}{}
		pages.Go(func() {
			defer func() { <-room }()
			var body strings.Builder
			for row := range rows {
				fmt.Fprintf(&body, "<li><a href=\"/posts/%d-%d\">row %d of page %d</a></li>\n", page, row, row*7919, page)
			}
			key := fmt.Sprintf("https://example.com\x00/p%d", page)
			raw, _ := json.Marshal(savedMeta{Key: key, Status: 200, Tags: []string{}, BuildID: "b", StoredAt: int64(1_800_000_000_000 + page),
				Headers: [][2]string{{"Content-Type", "text/html; charset=utf-8"}}, Bytes: body.Len(), Sum: bodySum([]byte(body.String()), "")})
			os.WriteFile(namer.fileFor(key)+".html", []byte(body.String()), 0o600)
			os.WriteFile(namer.fileFor(key)+".json", raw, 0o600)
		})
	}
	pages.Wait()
	return persist
}

// the same with a disk that costs nothing: what the boot computes
func BenchmarkBootPageCacheFromMemory(b *testing.B) {
	persist := savedPages(b, b.TempDir(), 500, 500)
	var held sync.Map
	persist.readFile = func(name string) ([]byte, error) {
		if raw, ok := held.Load(name); ok {
			return raw.([]byte), nil
		}
		raw, err := os.ReadFile(name)
		held.Store(name, raw)
		return raw, err
	}
	newIsr(nil, persist, func(string) {})
	b.ReportAllocs()
	for b.Loop() {
		newIsr(nil, persist, func(string) {})
	}
}

func BenchmarkBootPageCache(b *testing.B) {
	persist := savedPages(b, b.TempDir(), 1000, 500)
	b.ReportAllocs()
	for b.Loop() {
		if i := newIsr(nil, persist, func(string) {}); i.cache.size() != maxCachedPages {
			b.Fatal(i.cache.size())
		}
	}
}

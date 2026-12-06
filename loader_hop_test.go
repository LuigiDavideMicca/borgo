package borgo

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"
	"time"
)

func listMux() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/items", func(w http.ResponseWriter, r *http.Request) {
		JSON(w, 200, benchItems(100))
	})
	return mux
}

// what bun's fetch sends when the caller names no coding (bun 1.4.5)
const bunFetchAcceptEncoding = "gzip, deflate, br, zstd"

// The render service's loaders ask the internal listener for no coding
// (apiHopHeaders, util.ts): the answer crosses 127.0.0.1 as the json it is,
// with its length. The listener still negotiates for whoever asks otherwise,
// and the public port's answer to a browser is what it was.
func TestTheInternalListenerAnswersALoaderUncompressed(t *testing.T) {
	want, _ := json.Marshal(benchItems(100))
	want = append(want, '\n')
	internal := internalHandler(testInternalKey, nil, Middleware(listMux()), nil)
	ask := func(h http.Handler, accept string, key bool) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/api/items", nil)
		if accept != "" {
			r.Header.Set("Accept-Encoding", accept)
		}
		if key {
			r.Header.Set(internalKeyHeader, testInternalKey)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}

	w := ask(internal, "identity", true)
	if w.Code != 200 || w.Header().Get("Content-Encoding") != "" || w.Body.String() != string(want) {
		t.Fatalf("a loader refusing a coding: %d, Content-Encoding %q, %d bytes of %d", w.Code, w.Header().Get("Content-Encoding"), w.Body.Len(), len(want))
	}
	if w.Header().Get("Content-Length") != strconv.Itoa(len(want)) {
		t.Errorf("Content-Length %q for %d bytes", w.Header().Get("Content-Length"), len(want))
	}
	// the answer still varies by what was asked, and says so
	if w.Header().Get("Vary") != "Accept-Encoding" {
		t.Errorf("Vary %q", w.Header().Get("Vary"))
	}

	// a caller that takes gzip is still answered with it, on the same listener
	w = ask(internal, bunFetchAcceptEncoding, true)
	if w.Header().Get("Content-Encoding") != "gzip" || gunzip(t, w.Body.Bytes()) != string(want) {
		t.Errorf("a caller taking gzip: Content-Encoding %q, %d bytes", w.Header().Get("Content-Encoding"), w.Body.Len())
	}
	// and the refusal opens nothing: no key, no answer
	if w = ask(internal, "identity", false); w.Code != http.StatusForbidden {
		t.Errorf("without the key: %d", w.Code)
	}

	// the public port: a browser's gzip is honoured as before
	renderer := fakeRenderer(t, nil)
	defer renderer.Close()
	u, _ := url.Parse(renderer.URL)
	// the front is handed the same routes behind the same middleware
	public := newFrontHandler(Middleware(listMux()), frontOptions{trusted: trustAll}, u, testInternalKey, time.Second)
	publicAsk := func(accept string) *httptest.ResponseRecorder { return ask(public, accept, false) }
	if w = publicAsk("gzip, deflate, br"); w.Header().Get("Content-Encoding") != "gzip" || gunzip(t, w.Body.Bytes()) != string(want) {
		t.Errorf("the public port to a browser: Content-Encoding %q", w.Header().Get("Content-Encoding"))
	}
	if w = publicAsk(""); w.Header().Get("Content-Encoding") != "" || w.Body.String() != string(want) {
		t.Errorf("the public port to a client naming no coding: Content-Encoding %q", w.Header().Get("Content-Encoding"))
	}
}

func benchLoaderAnswer(b *testing.B, accept string) {
	internal := internalHandler(testInternalKey, nil, Middleware(listMux()), nil)
	r := httptest.NewRequest("GET", "/api/items", nil)
	b.ReportAllocs()
	for b.Loop() {
		// the chain writes on the request's header: a fresh one each time
		r.Header = http.Header{internalKeyHeader: {testInternalKey}, "Accept-Encoding": {accept}}
		internal.ServeHTTP(&discardResponse{header: http.Header{}}, r)
	}
}

// the internal listener answering a loader the benchmark's 9.5 kB list: as
// bun's fetch asks by itself, and as the render service asks now
func BenchmarkLoaderAnswer9kBGzip(b *testing.B)     { benchLoaderAnswer(b, bunFetchAcceptEncoding) }
func BenchmarkLoaderAnswer9kBIdentity(b *testing.B) { benchLoaderAnswer(b, "identity") }

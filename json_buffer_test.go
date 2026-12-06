package borgo

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type jsonShape struct {
	ID      int               `json:"id"`
	Title   string            `json:"title"`
	Done    bool              `json:"done,omitempty"`
	Tags    []string          `json:"tags"`
	Meta    map[string]any    `json:"meta,omitempty"`
	Raw     json.RawMessage   `json:"raw,omitempty"`
	When    time.Time         `json:"when"`
	Ptr     *jsonShape        `json:"ptr"`
	Bytes   []byte            `json:"bytes"`
	Float   float64           `json:"float"`
	Strings map[string]string `json:"strings"`
}

type selfMarshalled struct{ text string }

func (s selfMarshalled) MarshalJSON() ([]byte, error) {
	if s.text == "" {
		return nil, errors.New("nothing to say")
	}
	return []byte(s.text), nil
}

// halfThenFails writes a first field, then cannot go on
type halfThenFails struct {
	A string         `json:"a"`
	B selfMarshalled `json:"b"`
}

// what borgo.JSON wrote before the buffer was pooled: json.Marshal's bytes
// and one newline
func marshalledBefore(t *testing.T, v any) []byte {
	t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("the value does not marshal: %v", err)
	}
	return append(data, '\n')
}

func TestJSONWritesTheBytesMarshalReturnsAndANewline(t *testing.T) {
	when := time.Date(2026, 1, 2, 3, 4, 5, 6, time.UTC)
	values := []any{
		nil,
		"",
		"plain",
		// html is escaped, and so are the two separators javascript ends a line on
		`<script>alert("x") && 1 > 0</script>` + "\u2028\u2029",
		// invalid utf-8 is replaced, not passed
		"caf\xe9 \xff",
		"tab\tnewline\ncontrol\x01 città 日本 😀",
		0, -1, 1.5, 1e21, 1e-7, float32(0.1), math.MaxInt64, uint64(math.MaxUint64),
		true, false, int8(-8), []byte("bytes on their own"),
		[]int{}, []int(nil), []string{"a", "b"},
		map[string]int{"z": 1, "a": 2, "m": 3},
		map[int]string{2: "b", 1: "a"},
		map[string]any{"error": "not found", "fields": map[string]string{"email": "is required"}},
		jsonShape{},
		jsonShape{ID: 7, Title: "a <b> & c", Done: true, Tags: []string{"x"}, Meta: map[string]any{"n": nil, "list": []any{1, "two", 3.5}},
			Raw: json.RawMessage(`{ "spaced" : [ 1 , 2 ] }`), When: when, Ptr: &jsonShape{ID: 8}, Bytes: []byte("bytes"), Float: 0.1, Strings: map[string]string{"<": ">"}},
		[]jsonShape{{ID: 1}, {ID: 2}},
		selfMarshalled{text: `{"own" :  "<encoding>"}`},
		json.RawMessage(`[1,
			2]`),
		struct {
			Message string `json:"message"`
		}{"hello, world"},
		&when,
		strings.Repeat("0123456789", 20000),
	}
	for round := range 2 {
		for n, v := range values {
			w := httptest.NewRecorder()
			writeJSON(w, 201, v)
			want := marshalledBefore(t, v)
			if !bytes.Equal(w.Body.Bytes(), want) {
				t.Errorf("round %d, value %d (%T): wrote %.80q, Marshal and a newline are %.80q", round, n, v, w.Body.Bytes(), want)
			}
			if w.Code != 201 || w.Header().Get("Content-Type") != "application/json" || w.Header().Get("Content-Length") != strconv.Itoa(len(want)) {
				t.Errorf("round %d, value %d: %d %q, Content-Length %q for %d bytes", round, n, w.Code, w.Header().Get("Content-Type"), w.Header().Get("Content-Length"), len(want))
			}
		}
	}
}

// a value that fails halfway has already put bytes in the buffer: they are
// neither sent nor left for the next response to start with
func TestJSONThatDoesNotEncodeAnswers500AndLeavesNothingInTheBuffer(t *testing.T) {
	for _, bad := range []any{
		make(chan int),
		math.NaN(),
		halfThenFails{A: "written before the failure"},
		[]any{"one", "two", func() {}},
		map[string]any{"a": 1, "b": selfMarshalled{}},
	} {
		w := httptest.NewRecorder()
		said := captureLog(t, func() { writeJSON(w, 200, bad) })
		if w.Code != 500 || w.Body.String() != `{"error":"response encoding failed"}`+"\n" {
			t.Errorf("%T: %d %q", bad, w.Code, w.Body.String())
		}
		if _, err := json.Marshal(bad); err == nil || !strings.Contains(said, "a response does not encode as json: "+err.Error()) {
			t.Errorf("%T: logged %q, Marshal's own error is %v", bad, said, err)
		}
		if w.Header().Get("Content-Length") != "" {
			t.Errorf("%T: a failed encoding declared a length of %q", bad, w.Header().Get("Content-Length"))
		}
		// whichever buffer the next response is handed, it starts empty
		for range 4 {
			w = httptest.NewRecorder()
			writeJSON(w, 200, map[string]string{"after": "the failure"})
			if w.Body.String() != `{"after":"the failure"}`+"\n" {
				t.Errorf("after %T: %q", bad, w.Body.String())
			}
		}
	}
}

func TestJSONBufferPastItsCapIsNotKept(t *testing.T) {
	small := bytes.NewBuffer(make([]byte, 0, jsonBufferKeep))
	small.WriteString("left over")
	if !parkJSONBuffer(small) || small.Len() != 0 {
		t.Errorf("a buffer of %d bytes was not parked empty", small.Cap())
	}
	large := bytes.NewBuffer(make([]byte, 0, jsonBufferKeep+1))
	if parkJSONBuffer(large) {
		t.Errorf("a buffer of %d bytes was kept, past the cap of %d", large.Cap(), jsonBufferKeep)
	}
	// and a response of that size is still written whole
	big := strings.Repeat("x", 4*jsonBufferKeep)
	w := httptest.NewRecorder()
	writeJSON(w, 200, big)
	if w.Body.Len() != len(big)+3 {
		t.Errorf("a %d byte string was written as %d bytes", len(big), w.Body.Len())
	}
}

// retainingWriter keeps what it was handed until the handler has returned,
// as net/http's own writer keeps a small body in its buffer: by copy
type retainingWriter struct {
	header http.Header
	body   []byte
}

func (r *retainingWriter) Header() http.Header { return r.header }
func (r *retainingWriter) WriteHeader(int)     {}
func (r *retainingWriter) Write(p []byte) (int, error) {
	r.body = append(r.body, p...)
	return len(p), nil
}

// responses written at once, through the whole middleware chain, each read
// back after others have reused the buffers: nobody receives another's body
func TestJSONAtOnceEachResponseIsItsOwn(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/echo/{n}", func(w http.ResponseWriter, r *http.Request) {
		n, _ := strconv.Atoi(r.PathValue("n"))
		JSON(w, 200, map[string]any{"n": n, "pad": strings.Repeat(r.PathValue("n")+" ", 50+n*40)})
	})
	h := Middleware(mux)
	var wg sync.WaitGroup
	errs := make(chan string, 16)
	for g := range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			want := fmt.Sprintf(`{"n":%d,"pad":"%s"}`+"\n", g, strings.Repeat(strconv.Itoa(g)+" ", 50+g*40))
			for range 200 {
				w := &retainingWriter{header: http.Header{}}
				h.ServeHTTP(w, httptest.NewRequest("GET", "/api/echo/"+strconv.Itoa(g), nil))
				if string(w.body) != want {
					errs <- fmt.Sprintf("goroutine %d read %.60q", g, w.body)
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

type benchItem struct {
	ID        int    `json:"id"`
	Title     string `json:"title"`
	Done      bool   `json:"done"`
	Tag       string `json:"tag"`
	CreatedAt string `json:"createdAt"`
}

type benchList struct {
	Items []benchItem `json:"items"`
	Count int         `json:"count"`
}

// the list the benchmark's api-list scenario answers: 100 items, 9.5 kB
func benchItems(n int) benchList {
	tags := [4]string{"alpha", "beta", "gamma", "delta"}
	items := make([]benchItem, n)
	for i := range items {
		id := i + 1
		items[i] = benchItem{ID: id, Title: "Item " + strconv.Itoa(id), Done: id%3 == 0, Tag: tags[id%4], CreatedAt: "2026-01-01T00:00:00Z"}
	}
	return benchList{Items: items, Count: n}
}

func benchWriteJSON[T any](b *testing.B, v T) {
	b.ReportAllocs()
	for b.Loop() {
		JSON(&discardResponse{header: http.Header{}}, 200, v)
	}
}

func BenchmarkJSONList9kB(b *testing.B) { benchWriteJSON(b, benchItems(100)) }

func BenchmarkJSONHello(b *testing.B) {
	benchWriteJSON(b, struct {
		Message string `json:"message"`
	}{"hello, world"})
}

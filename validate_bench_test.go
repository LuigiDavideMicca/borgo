package borgo

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type benchForm struct {
	Email string   `json:"email"`
	Name  string   `json:"name"`
	Age   int      `json:"age"`
	Tags  []string `json:"tags"`
}

const benchBody = `{"email":"ada@example.com","name":"Ada Lovelace","age":36,"tags":["one","two"]}`

func benchBind[T any](b *testing.B, bind func(*http.Request) (T, error)) {
	r := httptest.NewRequest("POST", "/api/signup", nil)
	r.Header.Set("Content-Type", "application/json")
	b.ReportAllocs()
	for b.Loop() {
		r.Body = io.NopCloser(strings.NewReader(benchBody))
		if _, err := bind(r); err != nil {
			b.Fatal(err)
		}
	}
}

// what a struct without check tags costs: the numbers of 1.7 are its gate
func BenchmarkBindUntagged(b *testing.B)      { benchBind(b, Bind[benchForm]) }
func BenchmarkBindValidUntagged(b *testing.B) { benchBind(b, BindValid[benchForm]) }

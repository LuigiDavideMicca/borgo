package borgo

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"
)

// what every request on the public port pays to be counted, traced and
// written down
func BenchmarkARequestWrittenDown(b *testing.B) {
	before := slog.Default()
	defer slog.SetDefault(before)
	slog.SetDefault(slog.New(slog.NewJSONHandler(io.Discard, nil)))
	for name, on := range map[string]string{"api": "GET /api/items/{id}", "page": "/items/:id"} {
		b.Run(name, func(b *testing.B) {
			h := observeRequests(newMetrics(time.Now()), false, observation{accessLog: true}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				setKind(r, pageKind(r))
				setRouteLabel(r, on)
				w.WriteHeader(http.StatusNoContent)
			}))
			r := httptest.NewRequest("GET", "/api/items/42?page=2&sort=name", nil)
			b.ReportAllocs()
			for b.Loop() {
				h.ServeHTTP(httptest.NewRecorder(), r)
			}
		})
	}
}

func BenchmarkRefuseNul(b *testing.B) {
	type item struct {
		Name string            `json:"name"`
		Tags []string          `json:"tags"`
		Meta map[string]string `json:"meta"`
		N    int               `json:"n"`
	}
	body := struct {
		Items []item `json:"items"`
	}{}
	for range 100 {
		body.Items = append(body.Items, item{"a name of some length", []string{"one", "two", "three"}, map[string]string{"colour": "red", "size": "m"}, 3})
	}
	v := reflect.ValueOf(&body)
	b.ReportAllocs()
	for b.Loop() {
		if err := refuseNul(v); err != nil {
			b.Fatal(err)
		}
	}
}

package borgo

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

// the count of spans dropped is said once a minute: what was dropped in
// between is in the next line, not lost
func TestSpansDroppedBetweenTwoWarningsAreCounted(t *testing.T) {
	collector := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer collector.Close()
	var mu sync.Mutex
	total := 0
	e := &otelExporter{endpoint: collector.URL, client: collector.Client(), logf: func(format string, args ...any) {
		mu.Lock()
		defer mu.Unlock()
		if strings.Contains(format, "dropped") {
			n := 0
			fmt.Sscan(fmt.Sprint(args[0]), &n)
			total += n
		}
	}}
	e.start()
	e.dropped.Add(3)
	e.flush(context.Background())
	e.dropped.Add(4)
	e.flush(context.Background())
	// the last word is at the end
	e.shutdown(context.Background())
	mu.Lock()
	defer mu.Unlock()
	if total != 7 {
		t.Errorf("%d said dropped, of 7", total)
	}
}

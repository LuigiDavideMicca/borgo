package borgo

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// client waits, since nothing bounds Take.
type hungLimitStore struct{}

func (hungLimitStore) Take(ctx context.Context, _ string, _ int, _ time.Duration) (time.Duration, error) {
	<-ctx.Done()
	return 0, ctx.Err()
}

func TestAStoreThatDoesNotAnswerHoldsNoRequestForGood(t *testing.T) {
	h := LimitWith(LimitOptions{Most: 5, Per: time.Minute, Store: hungLimitStore{}, Name: "contact"})(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(200)
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	r := httptest.NewRequest("POST", "/api/contact", nil).WithContext(ctx)
	done := make(chan int, 1)
	go func() {
		w := httptest.NewRecorder()
		h(w, r)
		done <- w.Code
	}()
	select {
	case code := <-done:
		if code != http.StatusServiceUnavailable {
			t.Errorf("a store that hangs: %d", code)
		}
	case <-time.After(10 * time.Second):
		t.Errorf("a store that does not answer held the request past 10s: LimitWith puts no deadline on Store.Take")
	}
}

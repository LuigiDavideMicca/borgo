package borgo

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/storage"
)

func TestImageMadeAndNotKeptAnswersEverybodyWaiting(t *testing.T) {
	settings := testImageSettings()
	settings.CacheSize = 1
	hold := make(chan struct{})
	store := &heldStore{Store: storage.Disk{Dir: t.TempDir()}, hold: hold}
	if _, err := store.Put(context.Background(), "a.jpg", strings.NewReader(string(jpegOf(t, photo(800, 600, 255)))), -1, storage.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	ri, _ := newTestImages(t, settings, store, ImageAccess{Allow: func(*http.Request, string) bool { return true }})
	var wg sync.WaitGroup
	codes := make([]int, 6)
	for i := range codes {
		wg.Go(func() { codes[i] = getImage(ri, src("store:a.jpg")+"&w=640").Code })
	}
	eventuallyTrue(t, func() bool { return store.stats.Load() == int32(len(codes)) })
	close(hold)
	wg.Wait()
	for i, code := range codes {
		if code != 200 {
			t.Errorf("request %d was answered %d", i, code)
		}
	}
}

func eventuallyTrue(t interface {
	Helper()
	Fatal(...any)
}, ok func() bool) {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatal("not within five seconds")
}

type heldStore struct {
	storage.Store
	hold  chan struct{}
	stats atomic.Int32
}

func (s *heldStore) Stat(ctx context.Context, key string) (storage.Info, error) {
	defer s.stats.Add(1)
	return s.Store.Stat(ctx, key)
}

func (s *heldStore) Open(ctx context.Context, key string) (storage.Object, error) {
	<-s.hold
	time.Sleep(50 * time.Millisecond)
	return s.Store.Open(ctx, key)
}

// a bucket that does not answer is not a picture that is not there: a 404
// is what a page's <img> gives up on, and what a cache may remember
func TestAStoreThatFailsIsNotAPictureThatIsMissing(t *testing.T) {
	disk := storage.Disk{Dir: t.TempDir()}
	if _, err := disk.Put(context.Background(), "a.jpg", bytes.NewReader(jpegOf(t, photo(400, 300, 255))), -1, storage.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	open := ImageAccess{Allow: func(*http.Request, string) bool { return true }}
	store := &refusingStore{Store: disk}
	ri, _ := newTestImages(t, testImageSettings(), store, open)
	for _, failing := range []string{"stat", "open"} {
		store.failing = failing
		w := getImage(ri, src("store:a.jpg")+"&w=128")
		if w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") == "" || strings.Contains(w.Body.String(), "bucket.internal") {
			t.Errorf("%s: %d %v %s", failing, w.Code, w.Header(), w.Body.String())
		}
	}
	// gone between the two questions: missing after all
	store.failing = "gone"
	if w := getImage(ri, src("store:a.jpg")+"&w=128"); w.Code != http.StatusNotFound {
		t.Errorf("removed meanwhile: %d", w.Code)
	}
	store.failing = ""
	if w := getImage(ri, src("store:a.jpg")+"&w=128"); w.Code != http.StatusOK {
		t.Errorf("back again: %d", w.Code)
	}
	if w := getImage(ri, src("store:b.jpg")+"&w=128"); w.Code != http.StatusNotFound {
		t.Errorf("missing: %d", w.Code)
	}
}

type refusingStore struct {
	storage.Store
	failing string
}

func (s *refusingStore) Stat(ctx context.Context, key string) (storage.Info, error) {
	if s.failing == "stat" {
		return storage.Info{}, errors.New("storage: head bucket.internal: refused")
	}
	return s.Store.Stat(ctx, key)
}

func (s *refusingStore) Open(ctx context.Context, key string) (storage.Object, error) {
	switch s.failing {
	case "open":
		return nil, errors.New("storage: get bucket.internal: refused")
	case "gone":
		return nil, storage.ErrNotFound
	}
	return s.Store.Open(ctx, key)
}

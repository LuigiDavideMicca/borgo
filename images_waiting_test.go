package borgo

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuigiDavideMicca/borgo/storage"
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

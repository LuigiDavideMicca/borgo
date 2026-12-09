package db

import (
	"path/filepath"
	"sync"
	"testing"
)

type row struct {
	ID    uint
	Title string
}

// Concurrent writers wait for each other instead of failing: without a busy
// timeout, the soak of 1.4 saw "database is locked" answered as a 500 to
// one write in four under load.
func TestConcurrentWritesWaitForTheLock(t *testing.T) {
	t.Setenv("DB_PATH", filepath.Join(t.TempDir(), "t.db"))
	Connect()
	sqlDB, err := DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	Migrate(&row{})
	var wg sync.WaitGroup
	errs := make(chan error, 200)
	for i := range 200 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := DB.Create(&row{Title: "w"}).Error; err != nil {
				errs <- err
			}
			_ = i
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatalf("a concurrent write failed: %v", err)
	}
}

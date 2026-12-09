package storage

import (
	"context"
	"errors"
	"strings"
	"testing"
)

// Delete of a key with no file is not an error, whatever else the store holds
func TestDeleteOfAKeyThatIsAFolderOfOthers(t *testing.T) {
	d := Disk{Dir: t.TempDir()}
	ctx := context.Background()
	if _, err := d.Put(ctx, "a/b", strings.NewReader("x"), 1, PutOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Stat(ctx, "a"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("stat a: %v", err)
	}
	if err := d.Delete(ctx, "a"); err != nil {
		t.Errorf("Delete of a key with no file: %v", err)
	}
	if _, err := d.Stat(ctx, "a/b"); err != nil {
		t.Errorf("a/b after Delete(a): %v", err)
	}
}

// a bucket holds "a" and "a/b" at once; a directory cannot, and says so by
// name instead of in each system's words for a rename onto a folder
func TestAKeyAndAKeyBelowItAreAConflictOnDisk(t *testing.T) {
	d := Disk{Dir: t.TempDir()}
	ctx := context.Background()
	if _, err := d.Put(ctx, "a/b", strings.NewReader("x"), 1, PutOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Put(ctx, "a", strings.NewReader("y"), 1, PutOptions{}); !errors.Is(err, ErrKeyConflict) {
		t.Errorf("Put a after a/b: %v", err)
	}
	if obj, err := d.Open(ctx, "a/b"); err != nil {
		t.Errorf("a/b after the refusal: %v", err)
	} else {
		obj.Close()
	}
	d2 := Disk{Dir: t.TempDir()}
	if _, err := d2.Put(ctx, "a", strings.NewReader("y"), 1, PutOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, err := d2.Put(ctx, "a/b/c", strings.NewReader("x"), 1, PutOptions{}); !errors.Is(err, ErrKeyConflict) {
		t.Errorf("Put a/b/c after a: %v", err)
	}
}

// Delete of the last file under a folder: an empty key deleted, then a Put of the folder's name as a key
func TestPutOfAKeyWhoseFolderWasEmptied(t *testing.T) {
	d := Disk{Dir: t.TempDir()}
	ctx := context.Background()
	d.Put(ctx, "a/b", strings.NewReader("x"), 1, PutOptions{})
	if err := d.Delete(ctx, "a/b"); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Put(ctx, "a", strings.NewReader("y"), 1, PutOptions{}); err != nil {
		t.Errorf("Put a after a/b was deleted: %v", err)
	}
}

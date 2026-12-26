package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// A checkout on Windows with core.autocrlf on, which is how git for Windows
// is installed, holds the generated files with CRLF, and the generator writes
// LF: every run rewrote every one of them, and git listed each as modified -
// a size that is not the index's is a change to it before it looks at a line -
// though no line had changed. A file that says what the generator would write,
// line ends apart, is left as it is.
func TestAGeneratedFileThatDiffersOnlyByItsLineEndsIsNotRewritten(t *testing.T) {
	path := filepath.Join(t.TempDir(), "api-types.d.ts")
	const checkedOut = "// generated\r\nexport type A = 1;\r\n"
	if err := os.WriteFile(path, []byte(checkedOut), 0o644); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Hour)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	writeIfChanged(path, "// generated\nexport type A = 1;\n")
	if got := raw(t, path); got != checkedOut {
		t.Errorf("the file was rewritten: %q", got)
	}
	// and still marked as regenerated, as a file that is byte for byte right is
	if info, err := os.Stat(path); err != nil || !info.ModTime().After(old.Add(time.Minute)) {
		t.Errorf("the file's time was left at %v: borgo doctor would call it stale", info.ModTime())
	}
	// another line is another file, CRLF or not
	writeIfChanged(path, "// generated\nexport type A = 2;\n")
	if got := raw(t, path); got != "// generated\nexport type A = 2;\n" {
		t.Errorf("a changed file was not written: %q", got)
	}
	// a lone carriage return is no line end: such a file is not the same
	if err := os.WriteFile(path, []byte("// generated\rexport type A = 2;\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	writeIfChanged(path, "// generated\nexport type A = 2;\n")
	if got := raw(t, path); got != "// generated\nexport type A = 2;\n" {
		t.Errorf("a file with a lone carriage return was kept: %q", got)
	}
}

// raw is the bytes of a file as they are: read gives them with the line ends
// the generator writes
func raw(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

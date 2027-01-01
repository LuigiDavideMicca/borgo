package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// failuresOf runs the generator on an app whose api is this one file
func failuresOf(t *testing.T, source string) []string {
	t.Helper()
	root := t.TempDir()
	for name, text := range map[string]string{"go.mod": "module app\n\ngo 1.27\n", "api/a.go": source} {
		path := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	err := run(root)
	if err == nil {
		t.Fatal("want a refusal")
	}
	return strings.Split(err.Error(), "\n")
}

// The compiler and the loader name one file by two paths, and each said every
// failure again.
func TestAFailureOfTheAPIIsSaidOnce(t *testing.T) {
	got := failuresOf(t, "package api\n\nimport \"fmt\"\n\nfunc List() {\n\tvar s string = 1\n}\n")
	joined := strings.Join(got, "\n")
	if len(got) != 3 || strings.Count(joined, "imported and not used") != 1 || !strings.Contains(joined, "api/a.go:3:8: ") {
		t.Errorf("want three lines, each once, by the path from the app:\n%s", joined)
	}
}

// One missing comma in a long table, and the parser goes on failing to the
// end of the file: the first is the one to read.
func TestAMissingCommaIsNotAHundredLines(t *testing.T) {
	var table strings.Builder
	table.WriteString("package api\n\nimport \"fmt\"\n\nvar all = []struct{ a, b string }{\n\t{\"x\", \"y\"}\n")
	for range 120 {
		table.WriteString("\t{\"x\", \"y\"},\n")
	}
	table.WriteString("}\n")
	got := failuresOf(t, table.String())
	if len(got) > shownSyntax+1 || !strings.Contains(got[0], "api/a.go:6:") || !strings.Contains(got[0], "comma") {
		t.Errorf("want the first failure first and %d lines at most, got %d:\n%s", shownSyntax+1, len(got), strings.Join(got, "\n"))
	}
	for _, line := range got {
		if strings.Contains(line, "imported and not used") {
			t.Errorf("what the types say of a file that does not parse is not a failure of its own:\n%s", line)
		}
	}
}

func TestManyFailuresAreCut(t *testing.T) {
	got := failuresOf(t, "package api\n\nfunc List() {\n"+strings.Repeat("\tmissing()\n", 40)+"}\n")
	if len(got) != shownFailures+1 || !strings.HasPrefix(got[shownFailures], "and ") {
		t.Errorf("want %d and a count, got %d:\n%s", shownFailures, len(got), strings.Join(got, "\n"))
	}
}

// The space is the mistake, not where the comment stands.
func TestARouteWithASpaceIsToldOfTheSpace(t *testing.T) {
	root := t.TempDir()
	for name, text := range map[string]string{
		"go.mod":   "module app\n\ngo 1.27\n",
		"api/a.go": "package api\n\nimport \"net/http\"\n\n// borgo:route GET /api/x\nfunc List(w http.ResponseWriter, r *http.Request) {}\n",
	} {
		path := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	out := captureStderr(t, func() { _ = run(root) })
	if !strings.Contains(out, "a.go:5:1: the route above List was ignored") || !strings.Contains(out, "no space after //") || strings.Contains(out, "not attached") {
		t.Errorf("got:\n%s", out)
	}
}

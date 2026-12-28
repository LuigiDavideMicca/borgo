package borgo

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// F12: a directive given permit= after borgogen last ran is a route without
// its guard, and the boot says so instead of serving it
func TestABinaryWithoutADeclaredGuardDoesNotBoot(t *testing.T) {
	mountedAttributesMu.Lock()
	was := mountedAttributes
	mountedAttributes = map[string]bool{}
	mountedAttributesMu.Unlock()
	t.Cleanup(func() { mountedAttributes = was })
	t.Chdir(t.TempDir())
	if err := CheckEnv(); err != nil {
		t.Fatalf("with no sources there is nothing to compare: %v", err)
	}
	os.Mkdir("api", 0o755)
	write := func(name, source string) {
		if err := os.WriteFile(filepath.Join("api", name), []byte(source), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	ExpectAttributes("DELETE /api/x/{id} limit=5/1m on=id permit=Erase")
	const mounted = "package api\r\n\r\n//borgo:route DELETE  /api/x/{id}   permit=Erase limit=5/1m on=id\r\nfunc a() {}\r\n//borgo:route GET /api/open\r\n//borgo:route POST /api/hook cross-site\r\n"
	write("x.go", mounted)
	write("x_test.go", "//borgo:route GET /api/t permit=Erase\n")
	write("other.go", "//go:build never\n\n//borgo:route GET /api/n permit=Erase\n")
	if err := CheckEnv(); err != nil {
		t.Errorf("a guard that is mounted: %v", err)
	}
	for _, c := range []struct{ name, line string }{
		{"permit= written since", "//borgo:route GET /api/y permit=List"},
		{"limit= written since", "//borgo:route GET /api/y limit=5/1m"},
		{"another action", "//borgo:route DELETE /api/x/{id} permit=List limit=5/1m on=id"},
		{"another path", "//borgo:route DELETE /api/z/{id} permit=Erase limit=5/1m on=id"},
	} {
		write("y.go", "package api\n"+c.line+"\nfunc y() {}\n")
		if err := CheckEnv(); err == nil || !strings.Contains(err.Error(), "api/y.go:2") || !strings.Contains(err.Error(), "BORGO_E3140") {
			t.Errorf("%s: booted, or said something else: %v", c.name, err)
		}
	}
}

package borgo

import (
	"runtime/debug"
	"strings"
	"testing"
)

func TestTwoBorgosInOneBinaryDoNotServe(t *testing.T) {
	was := buildDeps
	t.Cleanup(func() { buildDeps = was })
	freshOwners(t)
	for path, refused := range map[string]bool{
		"github.com/LuigiDavideMicca/borgo":         true,
		"github.com/LuigiDavideMicca/borgo/v2":      false,
		"github.com/LuigiDavideMicca/borgo/v3":      true,
		"github.com/LuigiDavideMicca/borgo/v2/x":    false,
		"github.com/LuigiDavideMicca/borgo/vendor":  false,
		"github.com/LuigiDavideMicca/borgo/saml/v2": false,
		"github.com/LuigiDavideMicca/borgo/ldap":    false,
		"github.com/acme/borgo":                     false,
	} {
		buildDeps = func() []*debug.Module {
			return []*debug.Module{{Path: "golang.org/x/image"}, {Path: path, Version: "v1.7.0"}}
		}
		err := checkPackagesAtBoot()
		if refused != (err != nil && strings.Contains(err.Error(), "[BORGO_E1007]") && strings.Contains(err.Error(), "go mod why -m "+path)) {
			t.Errorf("%s: %v", path, err)
		}
	}
}

// The same of a binary Go built: a package whose init() registers with a
// borgo of 1.x, in an app that serves with this one
func TestABinaryWithAPackageMadeFor1xDoesNotServe(t *testing.T) {
	if testing.Short() {
		t.Skip("builds a binary")
	}
	run := shopBinary(t, "example.com/shop", map[string]string{
		"go.mod+":      "\nrequire (\n\t" + borgoRepo + " v1.7.0\n\texample.com/kit v0.0.0\n)\n\nreplace " + borgoRepo + " => ./old\n\nreplace example.com/kit => ./kit\n",
		"old/go.mod":   "module " + borgoRepo + "\n\ngo GOVERSION\n",
		"old/borgo.go": "package borgo\n\nfunc Handle(string, any) {}\n",
		"kit/go.mod":   "module example.com/kit\n\ngo GOVERSION\n\nrequire " + borgoRepo + " v1.7.0\n",
		"kit/kit.go":   "package kit\n\nimport \"" + borgoRepo + "\"\n\nfunc init() { borgo.Handle(\"GET /api/kit\", nil) }\n",
		"main.go":      "package main\n\nimport (\n\t\"context\"\n\t\"fmt\"\n\t\"time\"\n\n\t\"BORGO\"\n\t_ \"example.com/kit\"\n)\n\nfunc main() {\n\tctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)\n\tdefer cancel()\n\tfmt.Println(borgo.ServeContext(ctx))\n}\n",
	})
	if out := run(); !strings.Contains(out, "[BORGO_E1007]") || !strings.Contains(out, borgoRepo+" v1.7.0 beside "+borgoImport) {
		t.Errorf("the binary said\n%s\nwant BORGO_E1007", out)
	}
}

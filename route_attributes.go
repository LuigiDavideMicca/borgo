package borgo

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

// The guards a directive declares - permit=, limit= - are mounted by
// api/borgo.gen.go, which borgogen writes. A go build that skips borgogen
// compiles the file as it was: a route given permit= since is mounted
// without it, and open. The generated file therefore says which guards it
// carries, and a boot that finds the sources beside it compares.

var (
	mountedAttributesMu sync.Mutex
	mountedAttributes   = map[string]bool{}
)

// ExpectAttributes is called by api/borgo.gen.go with the guards it mounts,
// each as "METHOD /path attribute...", the attributes in order. An app does
// not call it.
func ExpectAttributes(routes ...string) {
	mountedAttributesMu.Lock()
	defer mountedAttributesMu.Unlock()
	for _, r := range routes {
		mountedAttributes[r] = true
	}
}

// attributesRefusal compares the guards api/*.go declares with the ones this
// binary was built with. Where the sources are not - most images carry the
// binary alone - there is nothing to compare: borgo check does it before.
func attributesRefusal() error {
	declared := declaredAttributes("api")
	mountedAttributesMu.Lock()
	defer mountedAttributesMu.Unlock()
	for _, d := range declared {
		if !mountedAttributes[d.route] {
			return fmt.Errorf("borgo: %s: the directive says %q, and this binary was built without it: the route would be served with no such guard. api/borgo.gen.go is older than the directive - run borgo build, which writes it again [BORGO_E3140]", d.at, d.route)
		}
	}
	return nil
}

type declaredAttribute struct{ route, at string }

func declaredAttributes(dir string) []declaredAttribute {
	files, _ := filepath.Glob(filepath.Join(dir, "*.go"))
	var out []declaredAttribute
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") {
			continue
		}
		raw, err := os.ReadFile(file)
		if err != nil {
			continue
		}
		lines := strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n")
		for i, line := range lines {
			// a file the build leaves out mounts nothing, and which ones it
			// leaves out is the go command's to say
			if strings.HasPrefix(line, "//go:build ") {
				break
			}
			if route := guardedDirective(line); route != "" {
				out = append(out, declaredAttribute{route, fmt.Sprintf("%s:%d", filepath.ToSlash(file), i+1)})
			}
		}
	}
	return out
}

// guardedDirective is a //borgo:route line that declares permit= or limit=, in
// the one spelling borgogen writes; "" for any other line
func guardedDirective(line string) string {
	rest, ok := strings.CutPrefix(line, "//borgo:route")
	if !ok || rest == "" || rest[0] != ' ' && rest[0] != '\t' {
		return ""
	}
	fields := strings.Fields(rest)
	if len(fields) < 3 {
		return ""
	}
	attrs := fields[2:]
	sort.Strings(attrs)
	guards := false
	for _, a := range attrs {
		guards = guards || strings.HasPrefix(a, "permit=") || strings.HasPrefix(a, "limit=")
	}
	if !guards {
		return ""
	}
	return strings.Join(append(fields[:2:2], attrs...), " ")
}

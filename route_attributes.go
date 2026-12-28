package borgo

import (
	"fmt"
	"go/build/constraint"
	"os"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"sort"
	"strconv"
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
		if !builtHere(filepath.Base(file)) {
			continue
		}
		raw, err := os.ReadFile(file)
		if err != nil {
			continue
		}
		for _, d := range directivesOf(string(raw)) {
			out = append(out, declaredAttribute{d.route, fmt.Sprintf("%s:%d", filepath.ToSlash(file), d.line)})
		}
	}
	return out
}

// Which files a build takes and which comments are a function's is what
// go/build and go/parser say. Neither is imported: they are half a megabyte
// in every app's binary, for a scan most of them never make. The tests hold
// this to what those two answer.

type guardedLine struct {
	route string
	line  int
}

// directivesOf are the guards one file mounts: none in a file its
// constraints leave out, and none in a comment that is no function's
func directivesOf(source string) []guardedLine {
	lines, code := goLines(source)
	if !constraintsMatch(lines, code) {
		return nil
	}
	var out []guardedLine
	for i, line := range lines {
		if !code[i] {
			continue
		}
		route := guardedDirective(strings.TrimLeft(line, " \t"))
		if route == "" {
			continue
		}
		// the rest of the comment, and then the function it is about
		next := i + 1
		for next < len(lines) && (!code[next] || strings.HasPrefix(strings.TrimLeft(lines[next], " \t"), "//") || strings.HasPrefix(strings.TrimLeft(lines[next], " \t"), "/*")) {
			next++
		}
		if next < len(lines) && strings.HasPrefix(strings.TrimLeft(lines[next], " \t"), "func") {
			out = append(out, guardedLine{route, i + 1})
		}
	}
	return out
}

// goLines are the lines of a source file, and whether each begins outside of
// a block comment and a raw string
func goLines(source string) (lines []string, code []bool) {
	lines = strings.Split(strings.ReplaceAll(source, "\r\n", "\n"), "\n")
	code = make([]bool, len(lines))
	// what a line begins in: nothing, a block comment or a raw string
	const comment, raw = "*/", "`"
	within := ""
	for i, line := range lines {
		code[i] = within == ""
		for at := 0; at < len(line); {
			if within != "" {
				end := strings.Index(line[at:], within)
				if end == -1 {
					break
				}
				at += end + len(within)
				within = ""
				continue
			}
			switch {
			case strings.HasPrefix(line[at:], "//"):
				at = len(line)
			case strings.HasPrefix(line[at:], "/*"):
				within, at = comment, at+2
			case line[at] == '`':
				within, at = raw, at+1
			case line[at] == '"' || line[at] == '\'':
				quote := line[at]
				for at++; at < len(line) && line[at] != quote; at++ {
					if line[at] == '\\' {
						at++
					}
				}
				at++
			default:
				at++
			}
		}
	}
	return lines, code
}

// constraintsMatch reads //go:build, or the // +build lines of old
func constraintsMatch(lines []string, code []bool) bool {
	old := true
	for i, line := range lines {
		text := strings.TrimSpace(line)
		switch {
		case !code[i] || text == "" || strings.HasPrefix(text, "/*"):
			continue
		case !strings.HasPrefix(text, "//"):
			return old
		case constraint.IsGoBuild(text):
			// one that cannot be read is no build at all
			expr, err := constraint.Parse(text)
			return err == nil && expr.Eval(buildTag)
		case constraint.IsPlusBuild(text):
			expr, err := constraint.Parse(text)
			old = old && err == nil && expr.Eval(buildTag)
		}
	}
	return old
}

const (
	knownOS   = " aix android darwin dragonfly freebsd hurd illumos ios js linux nacl netbsd openbsd plan9 solaris wasip1 windows zos "
	knownArch = " 386 amd64 amd64p32 arm armbe arm64 arm64be loong64 mips mipsle mips64 mips64le mips64p32 mips64p32le ppc ppc64 ppc64le riscv riscv64 s390 s390x sparc sparc64 wasm "
	unixOS    = " aix android darwin dragonfly freebsd hurd illumos ios linux netbsd openbsd solaris "
)

func listed(list, word string) bool { return word != "" && strings.Contains(list, " "+word+" ") }

// builtHere is whether a file of this name is one of this system's
func builtHere(name string) bool {
	if name == "" || name[0] == '_' || name[0] == '.' || strings.HasSuffix(name, "_test.go") {
		return false
	}
	name, _, _ = strings.Cut(name, ".")
	// what comes before the first _ is a name, whatever it says
	parts := strings.Split(name, "_")[1:]
	n := len(parts)
	if n >= 2 && listed(knownOS, parts[n-2]) && listed(knownArch, parts[n-1]) {
		return buildTag(parts[n-2]) && buildTag(parts[n-1])
	}
	if n >= 1 && (listed(knownOS, parts[n-1]) || listed(knownArch, parts[n-1])) {
		return buildTag(parts[n-1])
	}
	return true
}

// buildTag is whether this binary was built with a tag
func buildTag(tag string) bool {
	// a constant of the system's own cannot stand beside the names below
	if tag == runtime.GOOS || tag == runtime.GOARCH || tag == runtime.Compiler {
		return true
	}
	switch tag {
	case "unix":
		return listed(unixOS, runtime.GOOS)
	case "linux":
		return runtime.GOOS == "android"
	case "solaris":
		return runtime.GOOS == "illumos"
	case "darwin":
		return runtime.GOOS == "ios"
	}
	if minor, ok := strings.CutPrefix(tag, "go1."); ok {
		want, err := strconv.Atoi(minor)
		return err == nil && want <= goMinor()
	}
	return buildTags()[tag]
}

func goMinor() int {
	version, ok := strings.CutPrefix(runtime.Version(), "go1.")
	if !ok {
		// a development build is of the version to come
		return 1 << 30
	}
	end := strings.IndexFunc(version, func(r rune) bool { return r < '0' || r > '9' })
	if end == -1 {
		end = len(version)
	}
	minor, _ := strconv.Atoi(version[:end])
	return minor
}

// buildTags are the ones the go command was given, as the binary has them
var buildTags = sync.OnceValue(func() map[string]bool {
	tags := map[string]bool{}
	info, ok := debug.ReadBuildInfo()
	if !ok {
		return tags
	}
	for _, s := range info.Settings {
		switch s.Key {
		case "-tags":
			for _, tag := range strings.FieldsFunc(s.Value, func(r rune) bool { return r == ',' || r == ' ' }) {
				tags[tag] = true
			}
		case "CGO_ENABLED":
			tags["cgo"] = s.Value == "1"
		case "-race":
			tags["race"] = s.Value == "true"
		}
	}
	return tags
})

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

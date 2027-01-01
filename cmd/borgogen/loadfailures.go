package main

import (
	"fmt"
	"path/filepath"
	"regexp"
	"strings"

	"golang.org/x/tools/go/packages"
)

// a place as the compiler (api\a.go:4:2) and the loader (the whole path) write it
var failurePlace = regexp.MustCompile(`^(.+\.go):(\d+)(?::\d+)?: (.*)$`)

const (
	shownFailures = 10
	// of one file that does not parse: what follows the first is often the
	// parser's own confusion, a missing comma read on to the end of the file
	shownSyntax = 3
)

// loadFailures is why the api does not load, each failure once and the first
// ones first. The driver's error carries the compiler's whole block, the
// loader's repeat it line by line under another spelling of the path, and the
// parser finds a hundred things wrong behind one missing comma.
func loadFailures(errs []packages.Error, root string) []string {
	abs, _ := filepath.Abs(root)
	type failure struct{ file, line, said string }
	var all []failure
	// a file that does not parse, and what is wrong with its syntax by line
	syntax := map[string]map[string]bool{}
	seen := map[failure]bool{}
	for _, e := range errs {
		for line := range strings.SplitSeq(e.Error(), "\n") {
			line = strings.TrimPrefix(strings.TrimRight(line, "\r"), "-: ")
			if line == "" || strings.HasPrefix(line, "# ") {
				continue
			}
			m := failurePlace.FindStringSubmatch(line)
			if m == nil {
				if one := (failure{said: line}); !seen[one] {
					seen[one] = true
					all = append(all, one)
				}
				continue
			}
			file := m[1]
			if rel, err := filepath.Rel(abs, file); filepath.IsAbs(file) && err == nil && !strings.HasPrefix(rel, "..") {
				file = rel
			}
			file = filepath.ToSlash(file)
			line = file + strings.TrimPrefix(line, m[1])
			if e.Kind == packages.ParseError || strings.HasPrefix(m[3], "syntax error") {
				if syntax[file] == nil {
					syntax[file] = map[string]bool{}
				}
				// the compiler's words and the parser's for one line are one failure
				if syntax[file][m[2]] {
					continue
				}
				syntax[file][m[2]] = true
				all = append(all, failure{file, "syntax", line})
				continue
			}
			key := failure{file, m[2], m[3]}
			if seen[key] {
				continue
			}
			seen[key] = true
			all = append(all, failure{file, m[2], line})
		}
	}
	var lines []string
	perFile := map[string]int{}
	left := 0
	for _, one := range all {
		// what the types of a file say while it does not parse follows from that
		if syntax[one.file] != nil {
			if perFile[one.file]++; one.line != "syntax" || perFile[one.file] > shownSyntax {
				left++
				continue
			}
		}
		if len(lines) == shownFailures {
			left++
			continue
		}
		lines = append(lines, one.said)
	}
	if left > 0 {
		lines = append(lines, fmt.Sprintf("and %d more, some of which may go with the first", left))
	}
	return lines
}

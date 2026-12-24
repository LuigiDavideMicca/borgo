package borgo

import (
	"path"
	"strings"
	"sync"
)

// What the access log writes for an address. /invite/<token> carries the
// token in its path, so the log writes the address as the app's routes name
// it: /invite/[token], /api/files/[id]. A file of public/ is written as it
// was asked for. An address no route names keeps its first segment only,
// /wp-admin/[...]: the rest is something a client typed, not a name the app
// gave out, and a route the log could not see - a page table the render
// service has not handed over - must not be the one that leaks.

// pathNames is what the log names addresses by: the api's patterns, and the
// page table when the app has pages.
type pathNames struct {
	api []apiPattern
	// the page table as last read; nil while it has not been. Nil itself for
	// an api served alone, which has no pages
	pages func() *routeTable
}

type apiPattern struct {
	text     string
	segments []string
	// segments[i] is a {wildcard}; rest is a {name...} or a trailing slash
	wild []bool
	rest bool
	// the {name...} the rest is named by; empty for a trailing slash
	restName string
	literals int
}

func newPathNames(api []string, pages func() *routeTable) *pathNames {
	names := &pathNames{pages: pages}
	for _, p := range api {
		if compiled, ok := compileAPIPattern(p); ok {
			names.api = append(names.api, compiled)
		}
	}
	return names
}

// compileAPIPattern reads a net/http pattern the way the mux matches it,
// without its method: the log names a 405 by the route it missed
func compileAPIPattern(pattern string) (apiPattern, bool) {
	_, p, hasMethod := strings.Cut(pattern, " ")
	if !hasMethod {
		p = pattern
	}
	if !strings.HasPrefix(p, "/") {
		return apiPattern{}, false
	}
	a := apiPattern{text: p}
	body := p[1:]
	switch {
	case strings.HasSuffix(body, "{$}"):
		body = strings.TrimSuffix(body, "{$}")
	case body == "" || strings.HasSuffix(body, "/"):
		a.rest = true
	}
	body = strings.TrimSuffix(body, "/")
	if body == "" {
		return a, true
	}
	for _, segment := range strings.Split(body, "/") {
		if strings.HasPrefix(segment, "{") && strings.HasSuffix(segment, "...}") {
			a.rest, a.restName = true, strings.TrimSuffix(segment[1:], "...}")
			break
		}
		wild := strings.HasPrefix(segment, "{") && strings.HasSuffix(segment, "}")
		if wild {
			segment = segment[1 : len(segment)-1]
		} else {
			a.literals++
		}
		a.segments = append(a.segments, segment)
		a.wild = append(a.wild, wild)
	}
	return a, true
}

func (a apiPattern) matches(segments []string) bool {
	if len(segments) < len(a.segments) || (!a.rest && len(segments) != len(a.segments)) {
		return false
	}
	for i, s := range a.segments {
		if a.wild[i] {
			if segments[i] == "" {
				return false
			}
		} else if segments[i] != s {
			return false
		}
	}
	return true
}

func (a apiPattern) named() string {
	var b strings.Builder
	for i, s := range a.segments {
		b.WriteByte('/')
		if a.wild[i] {
			b.WriteString("[" + s + "]")
		} else {
			b.WriteString(s)
		}
	}
	switch {
	case a.rest && a.restName != "":
		b.WriteString("/[..." + a.restName + "]")
	case a.rest:
		b.WriteString("/[...]")
	case b.Len() == 0:
		b.WriteByte('/')
	}
	return b.String()
}

// pageNamed writes a page pattern as its file names it: /invite/:token as
// /invite/[token], /docs/:slug+ as /docs/[...slug], /docs/:slug* as
// /docs/[[...slug]]
func pageNamed(pattern string) string {
	segments := strings.Split(pattern, "/")
	for i, s := range segments {
		switch {
		case !strings.HasPrefix(s, ":"):
		case strings.HasSuffix(s, "+"):
			segments[i] = "[..." + s[1:len(s)-1] + "]"
		case strings.HasSuffix(s, "*"):
			segments[i] = "[[..." + s[1:len(s)-1] + "]]"
		default:
			segments[i] = "[" + s[1:] + "]"
		}
	}
	return strings.Join(segments, "/")
}

// what each pattern a request was served by is written as: the app's routes,
// which are few and do not change
var patternNames sync.Map // string -> string

// patternNamed writes the pattern a request was labelled with, an api's or a
// page's; "" when it names no address of its own
func patternNamed(pattern string) string {
	if known, ok := patternNames.Load(pattern); ok {
		return known.(string)
	}
	named := ""
	if strings.Contains(pattern, " ") {
		if a, ok := compileAPIPattern(pattern); ok {
			named = a.named()
		}
	} else if strings.HasPrefix(pattern, "/") && pattern != "/api/*" {
		named = pageNamed(pattern)
	}
	patternNames.Store(pattern, named)
	return named
}

// loggedPath is the path the access log writes: never one of the request's
// own segments where a route has a parameter.
func loggedPath(requested string, label *routeLabel, names *pathNames) string {
	if label != nil && label.file {
		return requested
	}
	// the front's own doors - /healthz, /readyz, /metrics, /_vitals, /ws -
	// have one name each, and no page table renames them: in an app with
	// pages/[fw].tsx a GET /metrics was written as /[fw], a page nobody asked
	if label != nil {
		switch label.kind {
		case kindMonitor, kindVitals, kindWebSocket:
			return path.Clean("/" + requested)
		}
	}
	if label != nil {
		if named := patternNamed(label.pattern); named != "" {
			return named
		}
	}
	cleaned := path.Clean("/" + requested)
	if names != nil {
		if pages := names.pages; pages != nil {
			if t := pages(); t != nil {
				if i, ok := t.matchDecoded(cleaned); ok {
					return pageNamed(t.entries[i].pattern)
				}
			} else if !inProcess(cleaned) {
				return "/[...]"
			}
		}
		segments := strings.Split(strings.TrimPrefix(cleaned, "/"), "/")
		best := -1
		for i, a := range names.api {
			if a.matches(segments) && (best < 0 || a.literals > names.api[best].literals) {
				best = i
			}
		}
		if best >= 0 {
			return names.api[best].named()
		}
	}
	first, rest, more := strings.Cut(strings.TrimPrefix(cleaned, "/"), "/")
	if more && rest != "" {
		return "/" + first + "/[...]"
	}
	return cleaned
}

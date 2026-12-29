// Package navigation holds, for now, the Go half of the reference of
// docs/design/navigation-format.md: a reader and a writer of the answers a
// navigation by data reads, for the tests alone. The other half is
// packages/borgo/test/navigation-format.ts, and both are held to the same
// cases, packages/borgo/test/fixtures/navigation-format.json. Section numbers
// are the document's.
package navigation

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"math"
	"os"
	"reflect"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"testing"
	"unicode/utf8"
)

type (
	obj = map[string]any
	arr = []any
)

type refusal string

func refuse(code string) { panic(refusal(code)) }

// section 4
const (
	maxLine    = 16 << 20
	maxDepth   = 500
	maxNodes   = 200_000
	maxWaits   = 1000
	maxClients = 100
	maxProps   = 128
)

var (
	nameRe      = regexp.MustCompile(`^[a-zA-Z][\w.-]*$`)
	attributeRe = regexp.MustCompile(`^[:A-Z_a-z\x{C0}-\x{D7FF}\x{F900}-\x{FDCF}\x{FDF0}-\x{FFFD}][:A-Z_a-z\x{C0}-\x{D7FF}\x{F900}-\x{FDCF}\x{FDF0}-\x{FFFD}\-.0-9\x{B7}]*$`)
	headAttrRe  = regexp.MustCompile(`^[a-zA-Z][\w:-]*$`)
	fileRe      = regexp.MustCompile(`^[\w-][\w.-]*$`)
	tokenRe     = regexp.MustCompile(`^[0-9a-z]{8}$`)
	digestRe    = regexp.MustCompile(`^[\w-]{0,64}$`)
	scriptURL   = regexp.MustCompile(`(?i)^[\x00-\x1F ]*j[\r\n\t]*a[\r\n\t]*v[\r\n\t]*a[\r\n\t]*s[\r\n\t]*c[\r\n\t]*r[\r\n\t]*i[\r\n\t]*p[\r\n\t]*t[\r\n\t]*:`)
	scriptTag   = regexp.MustCompile(`(?i)</?script`)
	addressRe   = regexp.MustCompile(`(?i)^(?:https?://|/(?:$|[^/\\]))`)
	badInURL    = regexp.MustCompile(`[\x00-\x20\\]`)
)

const (
	blocked = "javascript:throw new Error('React has blocked a javascript: URL as a security precaution.')"
	csrf    = "__borgo_csrf"
)

func words(s string) map[string]bool {
	out := map[string]bool{}
	for _, w := range strings.Fields(s) {
		out[w] = true
	}
	return out
}

var (
	never    = words("script style link meta base html head body frameset noscript template")
	void     = words("area br col embed hr img input source track wbr")
	textOnly = words("textarea option title")
)

// a whole number a JSON number holds exactly, and says as its digits
func whole(v any) (int64, bool) {
	f, ok := v.(float64)
	if !ok || f != math.Trunc(f) || math.Abs(f) > 1<<53-1 {
		return 0, false
	}
	return int64(f), true
}

func count(v any, from int64) (int64, bool) {
	n, ok := whole(v)
	return n, ok && n >= from
}

func text(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	n, ok := whole(v)
	if !ok {
		refuse("value")
	}
	return strconv.FormatInt(n, 10)
}

func urlAttribute(tag, name string) bool {
	switch name {
	case "href", "src", "xlink:href":
		return true
	case "action":
		return tag == "form"
	case "formaction":
		return tag == "input" || tag == "button"
	case "data":
		return tag == "object"
	}
	return false
}

func handler(name string) bool { return len(name) >= 2 && strings.EqualFold(name[:2], "on") }

// --- the reader ---------------------------------------------------------------

type tab struct {
	Build     string `json:"build"`
	CSP       string `json:"csp"`
	File      string `json:"file"`
	Templates obj    `json:"templates"`
}

// what is drawn: a list of texts, elements and what stands for a wait
type list struct{ of []any }

type place struct {
	at       string
	space    string
	clients  int
	fallback bool
}

func (p place) step(name string) place { p.at += "/" + name; return p }

type waiting struct {
	place
	list *list
	late []string
}

type reader struct {
	templates obj
	waits     map[int64]*waiting
	seenWaits map[int64]bool
	slots     map[int64]bool
	code      map[int64]bool
	ids       []string
	nodes     int
	named     bool
}

func (r *reader) id(at, what string) { r.ids = append(r.ids, at+" "+what) }

func (r *reader) step() {
	if r.nodes++; r.nodes > maxNodes {
		refuse("limit")
	}
}

func put(l *list, one any) {
	if s, ok := one.(string); ok && len(l.of) > 0 {
		if last, ok := l.of[len(l.of)-1].(string); ok {
			l.of[len(l.of)-1] = last + s
			return
		}
	}
	l.of = append(l.of, one)
}

// an element drawn: its name, attributes and what it holds; html for a raw one
type element struct {
	name  string
	attrs obj
	kids  *list
	html  any
}

type component struct {
	ref   float64
	key   any
	props any
	slots []slot
}

type slot struct {
	path  any
	built bool
	kids  *list
}

// an element a component reads by its props, a child it only places, a list
type described struct {
	head []any
	kids *list
	// texts stay apart: a component counts them
	apart bool
}

func (r *reader) attributes(tag string, given any, hole func(any) any) obj {
	from, ok := given.(obj)
	if !ok {
		refuse("attribute")
	}
	out := obj{}
	for name, raw := range from {
		if !attributeRe.MatchString(name) || handler(name) || strings.EqualFold(name, "nonce") || name == "__proto__" {
			refuse("attribute")
		}
		var value string
		if _, number := raw.(float64); hole != nil && number {
			v := hole(raw)
			if v == nil {
				continue
			}
			value = text(v)
		} else if parts, ok := raw.(arr); hole != nil && ok {
			for _, part := range parts {
				if _, number := part.(float64); number {
					part = hole(part)
				}
				value += text(part)
			}
		} else if raw == nil && hole == nil {
			continue
		} else {
			value = text(raw)
		}
		if urlAttribute(tag, strings.ToLower(name)) && scriptURL.MatchString(value) && value != blocked {
			refuse("url")
		}
		out[name] = value
	}
	if _, valued := out["value"]; valued && tag == "input" && out["name"] == csrf {
		refuse("csrf")
	}
	return out
}

// the namespace an element is made in is its place's, never the answer's word
func named(name any, space string) (full, tag, inner string) {
	tag, ok := name.(string)
	if !ok || !nameRe.MatchString(tag) {
		refuse("name")
	}
	own := space
	switch tag {
	case "svg":
		own = "svg:"
	case "math":
		own = "math:"
	}
	lower := strings.ToLower(tag)
	if never[lower] || lower == "title" && own != "svg:" {
		refuse("name")
	}
	inner = own
	if own == "svg:" && tag == "foreignObject" {
		inner = ""
	}
	return own + tag, tag, inner
}

func nested(v any) bool {
	switch v.(type) {
	case arr, obj:
		return true
	}
	return false
}

func str(v any, code string) string {
	s, ok := v.(string)
	if !ok {
		refuse(code)
	}
	return s
}

func (r *reader) node(v any, into *list, c place) {
	r.step()
	switch v := v.(type) {
	case nil:
		return
	case string:
		if v != "" {
			put(into, v)
		}
		return
	case float64:
		put(into, text(v))
		return
	}
	n, ok := v.(arr)
	if !ok || len(n) == 0 {
		refuse("node")
	}
	kind, _ := n[0].(string)
	switch kind {
	case "t":
		if len(n) < 2 {
			refuse("node")
		}
		name := str(n[1], "node")
		r.id(c.at, "t:"+name)
		r.instance(name, n[2:], into, c)
	case "h":
		if len(n) < 3 {
			refuse("node")
		}
		full, tag, inner := named(n[1], c.space)
		r.id(c.at, "h:"+full)
		if len(n) > 3 && void[tag] {
			refuse("name")
		}
		made := element{name: full, attrs: r.attributes(tag, n[2], nil), kids: &list{}}
		for i, kid := range n[3:] {
			if textOnly[tag] && nested(kid) {
				refuse("node")
			}
			at := c.step(strconv.Itoa(i))
			at.space = inner
			r.node(kid, made.kids, at)
		}
		put(into, made)
	case "r":
		if len(n) != 4 {
			refuse("node")
		}
		html := str(n[3], "node")
		full, tag, _ := named(n[1], c.space)
		if void[tag] || textOnly[tag] {
			refuse("name")
		}
		if scriptTag.MatchString(html) {
			refuse("html")
		}
		r.id(c.at, "r:"+full)
		put(into, element{name: full, attrs: r.attributes(tag, n[2], nil), html: html})
	case "f":
		for i, kid := range n[1:] {
			r.node(kid, into, c.step(strconv.Itoa(i)))
		}
	case "l":
		if len(n) < 2 {
			refuse("node")
		}
		name := str(n[1], "node")
		keyed(n[2:], c, func(row arr, at place) {
			r.id(at.at, "t:"+name)
			r.instance(name, row, into, at)
		})
	case "k":
		keyed(n[1:], c, func(row arr, at place) {
			if len(row) != 1 {
				refuse("node")
			}
			r.node(row[0], into, at)
		})
	case "g":
		if len(n) != 4 && len(n) != 5 {
			refuse("node")
		}
		name, address := str(n[1], "node"), str(n[2], "node")
		// the page says so: what stands in for it if a client component of its fails, or null, the plain notice
		if len(n) == 5 && n[4] != nil {
			ref, ok := count(n[4], 0)
			if !ok || !r.code[ref] {
				refuse("component")
			}
		}
		r.node(n[3], into, c.step("g"+quote(name+"|"+address)))
	case "w":
		if len(n) != 3 {
			refuse("node")
		}
		number, ok := count(n[1], 0)
		if !ok {
			refuse("node")
		}
		// 0: a Suspense whose content was there in time
		if number == 0 {
			r.node(n[2], into, c.step("w"))
			return
		}
		// (what stands in while one thing is waited for does not wait itself)
		if r.seenWaits[number] || c.fallback {
			refuse("number")
		}
		if r.seenWaits[number] = true; len(r.seenWaits) > maxWaits {
			refuse("limit")
		}
		held, from := &list{}, len(r.ids)
		at := c.step("w~")
		at.fallback = true
		r.node(n[2], held, at)
		into.of = append(into.of, held)
		r.waits[number] = &waiting{place: c.step("w"), list: held, late: slices.Clone(r.ids[from:])}
	case "c":
		r.client(n, into, c)
	default:
		refuse("node")
	}
}

func (r *reader) client(n arr, into *list, c place) {
	if len(n) != 5 {
		refuse("node")
	}
	ref, ok := count(n[1], 0)
	slots, isList := n[4].(arr)
	if !ok || !isList {
		refuse("node")
	}
	if !r.code[ref] {
		refuse("component")
	}
	if c.clients >= maxClients {
		refuse("limit")
	}
	made := component{ref: float64(ref)}
	said := "null"
	if n[2] != nil {
		made.key = text(n[2])
		said = quote(made.key.(string))
	}
	r.id(c.at, "c:"+strconv.FormatInt(ref, 10)+":"+said)
	made.props = checkProps(n[3])
	taken := map[string]bool{}
	for _, s := range slots {
		s, ok := s.(arr)
		if !ok || len(s) != 4 {
			refuse("node")
		}
		r.number(s[0])
		path, ok := s[1].(arr)
		if !ok || len(path) == 0 || !vacant(made.props, path) || taken[quote(path)] {
			refuse("slot")
		}
		taken[quote(path)] = true
		// (which namespace is known when the component shows it: "?")
		within := c.step("s" + quote(path))
		within.space, within.clients = "?", c.clients+1
		kids := &list{}
		switch s[2] {
		case 1.0:
			r.asElements(s[3], kids, within)
		case 0.0:
			r.node(s[3], kids, within)
		default:
			refuse("node")
		}
		made.slots = append(made.slots, slot{path, s[2] == 1.0, kids})
	}
	into.of = append(into.of, made)
}

// a slot's number is its own in the whole answer
func (r *reader) number(v any) {
	n, ok := count(v, 1)
	if !ok || r.slots[n] {
		refuse("number")
	}
	r.slots[n] = true
}

// the rows of a list: [key, ...]. A key is of one row; those without one are
// told apart by their order
func keyed(rows arr, c place, draw func(arr, place)) {
	keys, unnamed := map[string]bool{}, 0
	for _, row := range rows {
		row, ok := row.(arr)
		if !ok || len(row) == 0 {
			refuse("node")
		}
		step := "#" + strconv.Itoa(unnamed)
		if row[0] == nil {
			unnamed++
		} else {
			key := text(row[0])
			if keys[key] {
				refuse("key")
			}
			keys[key] = true
			step = "k" + quote(key)
		}
		draw(row[1:], c.step(step))
	}
}

// a template with its values: as many as it has holes, each used where the
// template names its number
func (r *reader) instance(name string, values arr, into *list, c place) {
	t, known := r.templates[name]
	if !known {
		refuse("template")
	}
	template, ok := t.(arr)
	if !ok || len(template) == 0 {
		refuse("holes")
	}
	if holes, ok := count(template[0], 0); !ok || int(holes) != len(values) {
		refuse("holes")
	}
	used := map[int64]bool{}
	hole := func(v any) any {
		n, ok := count(v, 0)
		if !ok || int(n) >= len(values) {
			refuse("holes")
		}
		used[n] = true
		return values[n]
	}
	var build func(part any, into *list, at place)
	build = func(part any, into *list, at place) {
		switch part := part.(type) {
		case string:
			put(into, part)
		case float64:
			at.at = c.at + "/" + strconv.Itoa(int(part))
			r.node(hole(part), into, at)
		case arr:
			full, tag, inner := named(part[0], at.space)
			made := element{name: full, attrs: r.attributes(tag, part[1], hole), kids: &list{}}
			for _, kid := range part[2:] {
				if _, number := kid.(float64); number && textOnly[tag] && nested(hole(kid)) {
					refuse("node")
				}
				within := at
				within.space = inner
				build(kid, made.kids, within)
			}
			put(into, made)
		default:
			refuse("template")
		}
	}
	for _, part := range template[1:] {
		build(part, into, c)
	}
	if len(used) != len(values) {
		refuse("holes")
	}
}

// what a component reads of its children: elements by their props (built slots)
func (r *reader) asElements(v any, into *list, c place) {
	r.step()
	n, ok := v.(arr)
	if !ok {
		if _, object := v.(obj); object {
			refuse("node")
		}
		into.of = append(into.of, v)
		return
	}
	kind := ""
	if len(n) > 0 {
		kind, _ = n[0].(string)
	}
	kids := &list{}
	switch kind {
	case "s":
		if len(n) != 3 && len(n) != 4 {
			refuse("number")
		}
		r.number(n[1])
		r.node(n[2], kids, c.step("s"))
		head := arr{"#s"}
		if len(n) == 4 { // the key of the child, which a component may read
			head = append(head, obj{"key": text(n[3])})
		}
		into.of = append(into.of, described{head: head, kids: kids})
		return
	case "c":
		r.node(n, into, c)
		return
	case "a":
		for i, kid := range n[1:] {
			r.asElements(kid, kids, c.step(strconv.Itoa(i)))
		}
		into.of = append(into.of, described{head: arr{"#a"}, kids: kids, apart: true})
		return
	case "e":
		if len(n) < 4 {
			refuse("node")
		}
	default:
		refuse("node")
	}
	// "": a fragment, which has a key and children and nothing else
	full, tag := "", ""
	if n[1] != "" {
		full, tag, _ = named(n[1], "?")
	}
	var key any
	if n[2] != nil {
		key = text(n[2])
	}
	props := checkProps(n[3])
	if tag == "" && len(props) > 0 {
		refuse("attribute")
	}
	for name, value := range props {
		switch name {
		case "dangerouslySetInnerHTML", "ref", "children", "key", "nonce":
			refuse("attribute")
		}
		if handler(name) {
			refuse("attribute")
		}
		if s, ok := value.(string); ok && urlAttribute(tag, strings.ToLower(name)) && scriptURL.MatchString(s) && s != blocked {
			refuse("url")
		}
	}
	for i, kid := range n[4:] {
		r.asElements(kid, kids, c.step(strconv.Itoa(i)))
	}
	into.of = append(into.of, described{head: arr{"#e", full, key, props}, kids: kids, apart: true})
}

func checkProps(given any) obj {
	props, ok := given.(obj)
	if !ok {
		refuse("props")
	}
	var walk func(v any, depth int)
	walk = func(v any, depth int) {
		if depth > maxProps {
			refuse("limit")
		}
		switch v := v.(type) {
		case arr:
			for _, one := range v {
				walk(one, depth+1)
			}
		case obj:
			if _, proto := v["__proto__"]; proto {
				refuse("props")
			}
			for _, one := range v {
				walk(one, depth+1)
			}
		}
	}
	walk(props, 0)
	return props
}

// whether nothing stands in the props where a slot goes: under a key nothing,
// in a list a 0
func vacant(at any, path arr) bool {
	for i, key := range path {
		last := i == len(path)-1
		if name, ok := key.(string); ok {
			o, ok := at.(obj)
			if !ok || name == "__proto__" {
				return false
			}
			held, there := o[name]
			if last {
				return !there
			}
			if !there {
				return false
			}
			at = held
			continue
		}
		n, ok := count(key, 0)
		l, isList := at.(arr)
		if !ok || !isList || int(n) >= len(l) {
			return false
		}
		if last {
			return l[n] == 0.0
		}
		at = l[n]
	}
	return false
}

func quote(v any) string {
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	if err := e.Encode(v); err != nil {
		panic(err)
	}
	return strings.TrimSuffix(b.String(), "\n")
}

type drawn struct {
	dom   arr
	ids   []string
	head  any
	route string
	load  string
	to    string
}

func decode(source []byte, t tab) (out drawn, err error) {
	defer func() {
		if p := recover(); p != nil {
			code, ok := p.(refusal)
			if !ok {
				panic(p)
			}
			out, err = drawn{}, errors.New(string(code))
		}
	}()
	if !utf8.Valid(source) {
		refuse("utf8")
	}
	lines := bytes.Split(source, []byte("\n"))
	// what follows the last line end is a line that was cut
	cut := len(lines[len(lines)-1]) > 0
	lines = lines[:len(lines)-1]
	r := &reader{templates: obj{}, waits: map[int64]*waiting{}, seenWaits: map[int64]bool{}, slots: map[int64]bool{}, code: map[int64]bool{}}
	for name, def := range t.Templates {
		r.templates[name] = def
	}
	var tree *list
	token, ended := "", false
	for i, line := range lines {
		if ended {
			refuse("order")
		}
		frame, ok := parseLine(line).(arr)
		if !ok {
			refuse("frame")
		}
		if i == 0 {
			token, out.route, out.head = r.first(frame, t)
			continue
		}
		if len(frame) == 0 {
			refuse("frame")
		}
		kind := str(frame[0], "frame")
		if len(frame) < 2 || frame[1] != token {
			refuse("token")
		}
		switch kind {
		case "load", "go":
			if len(frame) != 3 {
				refuse("frame")
			}
			word := str(frame[2], "frame")
			// an answer that sends the visitor elsewhere says nothing after it
			if i != len(lines)-1 || cut {
				refuse("order")
			}
			if kind == "load" {
				return drawn{load: word}, nil
			}
			if !addressRe.MatchString(word) || badInURL.MatchString(word) {
				refuse("url")
			}
			return drawn{to: word}, nil
		case "d":
			if len(frame) != 4 {
				refuse("frame")
			}
			name := str(frame[2], "frame")
			if _, there := r.templates[name]; there {
				refuse("template")
			}
			r.templates[name] = frame[3]
		case "n":
			if len(frame) != 3 {
				refuse("frame")
			}
			if tree != nil {
				refuse("order")
			}
			if !r.named {
				refuse("template")
			}
			tree = &list{}
			r.node(frame[2], tree, place{})
		case "w", "x":
			if tree == nil {
				refuse("order")
			}
			if len(frame) != 4 {
				refuse("frame")
			}
			number, ok := count(frame[2], 1)
			if !ok {
				refuse("frame")
			}
			w := r.waits[number]
			if w == nil {
				refuse("number")
			}
			delete(r.waits, number)
			// a part that failed leaves its fallback, and says a digest and
			// nothing else
			if kind == "x" {
				if !digestRe.MatchString(str(frame[3], "frame")) {
					refuse("frame")
				}
				continue
			}
			for _, gone := range w.late {
				at := slices.Index(r.ids, gone)
				r.ids = slices.Delete(r.ids, at, at+1)
			}
			w.list.of = nil
			r.node(frame[3], w.list, w.place)
		case "z":
			if len(frame) != 3 || frame[2] != float64(i) {
				refuse("count")
			}
			if tree == nil {
				refuse("order")
			}
			if len(r.waits) > 0 {
				refuse("truncated")
			}
			ended = true
		default:
			refuse("frame")
		}
	}
	if cut || !ended {
		refuse("truncated")
	}
	sort.Strings(r.ids)
	out.dom, out.ids = flat(tree), r.ids
	return out, nil
}

func (r *reader) first(frame arr, t tab) (token, route string, head any) {
	if len(frame) == 0 || frame[0] != "borgo" {
		refuse("frame")
	}
	if len(frame) < 2 || frame[1] != 1.0 {
		refuse("version")
	}
	if len(frame) != 6 {
		refuse("frame")
	}
	token = str(frame[2], "frame")
	build := str(frame[3], "frame")
	route = str(frame[4], "frame")
	given, ok := frame[5].(obj)
	if !ok || !tokenRe.MatchString(token) {
		refuse("frame")
	}
	if build != t.Build {
		refuse("build")
	}
	head = obj{}
	csp := ""
	// (the order the answer has them in is lost here: two faults in one
	// header are told apart by nobody)
	for name, value := range given {
		switch name {
		case "tpl":
			r.named = true
			if s, ok := value.(string); !ok || (s != t.File && given["t"] == nil) {
				refuse("template")
			}
		case "t":
			set, ok := value.(obj)
			if !ok || given["tpl"] == nil {
				refuse("template")
			}
			r.templates = set
		case "csp":
			csp = str(value, "frame")
		case "code":
			list, ok := value.(arr)
			if !ok {
				refuse("frame")
			}
			for _, one := range list {
				one, ok := one.(arr)
				if !ok || len(one) != 3 {
					refuse("component")
				}
				ref, counted := count(one[0], 0)
				file := str(one[1], "component")
				str(one[2], "component")
				if !counted || r.code[ref] || !fileRe.MatchString(file) || !strings.HasSuffix(file, ".js") {
					refuse("component")
				}
				r.code[ref] = true
			}
		case "js":
			list, ok := value.(arr)
			if !ok {
				refuse("frame")
			}
			for _, one := range list {
				one, ok := one.(arr)
				if !ok || len(one) == 0 {
					refuse("component")
				}
				for i, file := range one {
					ending := ".css"
					if i == 0 {
						ending = ".js"
					}
					if name := str(file, "component"); !fileRe.MatchString(name) || !strings.HasSuffix(name, ending) {
						refuse("component")
					}
				}
			}
		case "head":
			said, ok := value.(obj)
			if !ok {
				refuse("frame")
			}
			for _, what := range []string{"meta", "links"} {
				list, _ := said[what].(arr)
				for _, tag := range list {
					tag, ok := tag.(obj)
					if !ok {
						refuse("frame")
					}
					for key, v := range tag {
						if _, isText := v.(string); !isText || !headAttrRe.MatchString(key) || handler(key) {
							refuse("attribute")
						}
					}
					if href, ok := tag["href"].(string); ok && !addressRe.MatchString(href) {
						refuse("url")
					}
				}
			}
			head = value
		case "over":
			list, ok := value.(arr)
			if !ok || len(list) != 2 {
				refuse("frame")
			}
			str(list[0], "frame")
			str(list[1], "frame")
		case "vt", "i18n":
		default:
			// both halves are of one build: what is not known here is a
			// mistake, not a newer server
			refuse("frame")
		}
	}
	if csp != t.CSP {
		refuse("csp")
	}
	return token, route, head
}

// one line of the answer. How deep it goes is counted by a loop, before
// anything goes down it
func parseLine(line []byte) any {
	if len(line) > maxLine {
		refuse("limit")
	}
	depth, quoted := 0, false
	for i := 0; i < len(line); i++ {
		switch c := line[i]; {
		case quoted && c == '\\':
			i++
		case c == '"':
			quoted = !quoted
		case quoted:
		case c == '[' || c == '{':
			if depth++; depth > maxDepth {
				refuse("limit")
			}
		case c == ']' || c == '}':
			depth--
		}
	}
	d := json.NewDecoder(bytes.NewReader(line))
	d.UseNumber()
	var v any
	if d.Decode(&v) != nil {
		refuse("json")
	}
	if _, err := d.Token(); err != io.EOF {
		refuse("json")
	}
	return numbers(v)
}

func numbers(v any) any {
	switch v := v.(type) {
	case json.Number:
		f, err := v.Float64()
		if err != nil {
			refuse("value") // 1e999: not a number the browser has
		}
		return f
	case arr:
		for i := range v {
			v[i] = numbers(v[i])
		}
	case obj:
		for k := range v {
			v[k] = numbers(v[k])
		}
	}
	return v
}

// what waited is drawn where it stands, texts beside one another are one
func flat(l *list) arr {
	out := &list{of: arr{}}
	for _, one := range l.of {
		if held, ok := one.(*list); ok {
			for _, p := range flat(held) {
				put(out, p)
			}
			continue
		}
		put(out, shown(one))
	}
	return out.of
}

func apart(l *list) arr {
	out := arr{}
	for _, one := range l.of {
		out = append(out, shown(one))
	}
	return out
}

func shown(one any) any {
	switch one := one.(type) {
	case element:
		if one.html != nil {
			return arr{one.name, one.attrs, obj{"html": one.html}}
		}
		return append(arr{one.name, one.attrs}, flat(one.kids)...)
	case component:
		slots := arr{}
		for _, s := range one.slots {
			if s.built {
				slots = append(slots, append(arr{s.path, 1.0}, apart(s.kids)...))
			} else {
				slots = append(slots, append(arr{s.path, 0.0}, flat(s.kids)...))
			}
		}
		return arr{"#c", one.ref, one.key, one.props, slots}
	case described:
		if one.apart {
			return append(slices.Clone(one.head), apart(one.kids)...)
		}
		return append(slices.Clone(one.head), flat(one.kids)...)
	}
	return one
}

// --- the writer ---------------------------------------------------------------

type source struct {
	Token string `json:"token"`
	Build string `json:"build"`
	Route string `json:"route"`
	Head  obj    `json:"head"`
	Defs  obj    `json:"defs"`
	Tree  any    `json:"tree"`
	Late  arr    `json:"late"`
}

// a page this format does not carry: the answer says so in one word
type wholePage string

func encode(p source, templates obj) (out string) {
	if p.Head == nil {
		p.Head = obj{}
	}
	first := arr{"borgo", 1, p.Token, p.Build, p.Route, p.Head}
	known := obj{}
	for _, from := range []obj{templates, p.Defs} {
		for name, def := range from {
			known[name] = def
		}
	}
	var lines []string
	defer func() {
		if r := recover(); r != nil {
			why, ok := r.(wholePage)
			if !ok {
				panic(r)
			}
			// (nobody was drawn the page: the name of its file is not told, 2.5)
			first[5] = obj{}
			out = quote(first) + "\n" + quote(arr{"load", p.Token, string(why)}) + "\n"
		}
	}()
	add := func(frame arr) { lines = append(lines, quote(frame)+"\n") }
	add(first)
	names := []string{}
	for name := range p.Defs {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		add(arr{"d", p.Token, name, p.Defs[name]})
	}
	add(arr{"n", p.Token, write(p.Tree, known)})
	for _, part := range p.Late {
		part := part.(arr)
		what := part[2]
		if part[0] != "x" {
			what = write(what, known)
		}
		add(arr{part[0], p.Token, part[1], what})
	}
	add(arr{"z", p.Token, len(lines)})
	return strings.Join(lines, "")
}

// what a parser leaves of a text: one line end, no NUL (U+FFFD in an
// attribute). Half a surrogate pair is U+FFFD since the JSON was read
func clean(s, nul string) string {
	return strings.NewReplacer("\r\n", "\n", "\r", "\n", "\x00", nul).Replace(s)
}

func said(v any, nul string) any {
	switch v := v.(type) {
	case float64:
		if n, ok := whole(v); ok {
			return n
		}
		// (encoding/json writes a number as JavaScript does)
		return quote(v)
	case bool:
		return strconv.FormatBool(v)
	}
	return clean(v.(string), nul)
}

func attribute(tag, name string, v any) any {
	switch v {
	case nil, false:
		return nil
	case true:
		if strings.HasPrefix(name, "aria-") || strings.HasPrefix(name, "data-") {
			return "true"
		}
		return ""
	}
	value := said(v, "\uFFFD")
	if s, ok := value.(string); ok && urlAttribute(tag, name) && scriptURL.MatchString(s) {
		return blocked
	}
	return value
}

// where a template puts its value number n: the attribute it is the whole of
func whereOf(part any, n int) (tag, name string, found bool) {
	p, ok := part.(arr)
	if !ok {
		return
	}
	rest := p[1:]
	if tag, element := p[0].(string); element {
		for name, v := range p[1].(obj) {
			if v == float64(n) {
				return tag, name, true
			}
		}
		rest = p[2:]
	}
	for _, kid := range rest {
		if tag, name, found = whereOf(kid, n); found {
			return
		}
	}
	return
}

func write(v any, known obj) any {
	child := func(v any) any {
		if nested(v) {
			return write(v, known)
		}
		if _, isBool := v.(bool); isBool || v == nil {
			return nil
		}
		if s := said(v, ""); s != "" {
			return s
		}
		return nil
	}
	children := func(vs arr) arr {
		out := arr{}
		for _, v := range vs {
			out = append(out, child(v))
		}
		return out
	}
	values := func(name string, vs arr) arr {
		out := arr{}
		for i, v := range vs {
			if tag, attr, ok := whereOf(known[name], i); ok {
				out = append(out, attribute(tag, attr, v))
			} else {
				out = append(out, child(v))
			}
		}
		return out
	}
	if o, ok := v.(obj); ok {
		read, ok := o["read"].(arr)
		if !ok {
			panic("an object is not something that can be drawn")
		}
		vs := arr{}
		for _, path := range read[2].(arr) {
			at := read[1]
			for _, key := range strings.Split(path.(string), ".") {
				held, _ := at.(obj)
				at = held[key]
			}
			vs = append(vs, at)
		}
		name := read[0].(string)
		return append(arr{"t", name}, values(name, vs)...)
	}
	n, ok := v.(arr)
	if !ok {
		return child(v)
	}
	if name, _ := n[1:][0].(string); (n[0] == "h" || n[0] == "r") && never[name] {
		panic(wholePage("element"))
	}
	switch n[0] {
	case "t":
		return append(arr{"t", n[1]}, values(n[1].(string), n[2:])...)
	case "r":
		// no code of borgo's reads HTML: the word anywhere in it is enough
		if scriptTag.MatchString(n[3].(string)) {
			panic(wholePage("raw"))
		}
		return n
	case "h":
		tag, given, attrs := n[1].(string), n[2].(obj), obj{}
		for name, v := range given {
			if handler(name) || name == "nonce" || !attributeRe.MatchString(name) {
				continue
			}
			// the visitor's own token is in their cookie, and the browser
			// writes it (section 5)
			if tag == "input" && name == "value" && given["name"] == csrf {
				continue
			}
			if value := attribute(tag, name, v); value != nil {
				attrs[name] = value
			}
		}
		return append(arr{"h", tag, attrs}, children(n[3:])...)
	case "f":
		return append(arr{"f"}, children(n[1:])...)
	case "l", "k":
		// a key given twice is the first's alone
		seen, from := map[string]bool{}, 1
		if n[0] == "l" {
			from = 2
		}
		out := slices.Clone(n[:from])
		for _, row := range n[from:] {
			row := row.(arr)
			var key any
			if row[0] != nil {
				key = said(row[0], "")
				s := strings.Trim(quote(key), `"`)
				if seen[s] {
					key = nil
				}
				seen[s] = true
			}
			if from == 2 {
				out = append(out, append(arr{key}, values(n[1].(string), row[1:])...))
			} else {
				out = append(out, append(arr{key}, children(row[1:])...))
			}
		}
		return out
	case "g":
		return arr{"g", n[1], n[2], child(n[3])}
	case "w":
		return arr{"w", n[1], child(n[2])}
	case "c":
		slots := arr{}
		for _, s := range n[4].(arr) {
			s := s.(arr)
			held := s[3]
			if s[2] == 0.0 {
				held = child(held)
			}
			slots = append(slots, arr{s[0], s[1], s[2], held})
		}
		return arr{"c", n[1], n[2], n[3], slots}
	}
	panic("no such node")
}

// --- the cases ----------------------------------------------------------------

// Several forms of one answer: its text, its lines, or pieces said so many
// times. A case may cut bytes off the end, or add bytes that are no text.
type wire struct {
	Text   *string  `json:"text"`
	Lines  []any    `json:"lines"`
	Pieces [][2]any `json:"pieces"`
	Bytes  []byte   `json:"-"`
	Hex    string   `json:"hex"`
}

func (w wire) bytes() []byte {
	var b bytes.Buffer
	if w.Text != nil {
		b.WriteString(*w.Text)
	}
	for _, line := range w.Lines {
		if s, ok := line.(string); ok {
			b.WriteString(s + "\n")
		} else {
			b.WriteString(quote(line) + "\n")
		}
	}
	for _, p := range w.Pieces {
		b.WriteString(strings.Repeat(p[0].(string), int(p[1].(float64))))
	}
	for i := 0; i+1 < len(w.Hex); i += 2 {
		n, err := strconv.ParseUint(w.Hex[i:i+2], 16, 8)
		if err != nil {
			panic(err)
		}
		b.WriteByte(byte(n))
	}
	return b.Bytes()
}

type testCase struct {
	Name   string  `json:"name"`
	Tab    *tab    `json:"tab"`
	Source *source `json:"source"`
	Wire   *wire   `json:"wire"`
	DOM    any     `json:"dom"`
	Head   any     `json:"head"`
	Refuse string  `json:"refuse"`
	Load   string  `json:"load"`
	Go     string  `json:"go"`
	Holds  int     `json:"nodes"`
	Absent []string
	Then   *struct {
		Wire wire     `json:"wire"`
		DOM  any      `json:"dom"`
		Kept []string `json:"kept"`
		Made []string `json:"made"`
		Gone []string `json:"gone"`
	} `json:"then"`
}

func same(t *testing.T, what string, got, want any) {
	t.Helper()
	// through JSON: a count of ours is an int, one that was read a float64
	var g, w any
	if json.Unmarshal([]byte(quote(got)), &g) != nil || json.Unmarshal([]byte(quote(want)), &w) != nil {
		t.Fatal("not JSON")
	}
	if !reflect.DeepEqual(g, w) {
		t.Errorf("%s:\n got %s\nwant %s", what, quote(got), quote(want))
	}
}

func minus(a, b []string) []string {
	out := []string{}
	for _, one := range a {
		if !slices.Contains(b, one) {
			out = append(out, one)
		}
	}
	return out
}

func TestNavigationFormat(t *testing.T) {
	raw, err := os.ReadFile("../../packages/borgo/test/fixtures/navigation-format.json")
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Tab   tab        `json:"tab"`
		Cases []testCase `json:"cases"`
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	if len(file.Cases) < 60 {
		t.Fatalf("%d cases: the file was cut", len(file.Cases))
	}
	for _, c := range file.Cases {
		t.Run(c.Name, func(t *testing.T) {
			at := file.Tab
			if c.Tab != nil {
				at = *c.Tab
			}
			var answer []byte
			if c.Wire != nil {
				answer = c.Wire.bytes()
			}
			if c.Source != nil {
				written := []byte(encode(*c.Source, at.Templates))
				for _, word := range c.Absent {
					if bytes.Contains(written, []byte(word)) {
						t.Errorf("%q is in the answer", word)
					}
				}
				if c.Wire != nil {
					got, want := bytes.Split(written, []byte("\n")), bytes.Split(answer, []byte("\n"))
					if len(got) != len(want) {
						t.Fatalf("%d lines written, want %d", len(got), len(want))
					}
					for i := range got[:len(got)-1] {
						same(t, "line "+strconv.Itoa(i), json.RawMessage(got[i]), json.RawMessage(want[i]))
					}
				}
				answer = written
			}
			got, err := decode(answer, at)
			if c.Refuse != "" {
				if err == nil || err.Error() != c.Refuse {
					t.Fatalf("refused with %v, want %s", err, c.Refuse)
				}
				return
			}
			if err != nil {
				t.Fatalf("refused: %v", err)
			}
			if got.load != c.Load || got.to != c.Go {
				t.Fatalf("load %q go %q, want %q %q", got.load, got.to, c.Load, c.Go)
			}
			if c.DOM != nil {
				same(t, "dom", got.dom, c.DOM)
			}
			if c.Head != nil {
				same(t, "head", got.head, c.Head)
			}
			if c.Holds != 0 && len(got.ids) != c.Holds {
				t.Errorf("%d nodes, want %d", len(got.ids), c.Holds)
			}
			if c.Then == nil {
				return
			}
			next, err := decode(c.Then.Wire.bytes(), at)
			if err != nil {
				t.Fatalf("the second answer refused: %v", err)
			}
			if c.Then.DOM != nil {
				same(t, "dom after", next.dom, c.Then.DOM)
			}
			// section 2.3: what has the same place, kind and name in both
			made, gone := minus(next.ids, got.ids), minus(got.ids, next.ids)
			same(t, "kept", minus(next.ids, made), c.Then.Kept)
			same(t, "made", made, c.Then.Made)
			same(t, "gone", gone, c.Then.Gone)
		})
	}
}

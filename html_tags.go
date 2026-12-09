package borgo

import "strings"

// htmlTag is one start tag of a document as a browser's tokenizer reads it:
// its name, every attribute in order (a repeated name included, which a
// browser drops and a check here must not), and for an element whose
// content is raw text - a script, a style - that text up to its end tag.
type htmlTag struct {
	name  string
	attrs []htmlAttr
	text  string
}

type htmlAttr struct {
	name  string // lowercase
	value string
	// written with no value at all: `<script nonce>`
	bare bool
}

func (t htmlTag) attr(name string) (htmlAttr, bool) {
	for _, a := range t.attrs {
		if a.name == name {
			return a, true
		}
	}
	return htmlAttr{}, false
}

// elements whose content is text up to their end tag, never markup.
// noscript is one in a browser with scripting on, which is the browser a
// script runs in
var rawTextElements = map[string]bool{
	"script": true, "style": true, "textarea": true, "title": true, "xmp": true,
	"iframe": true, "noembed": true, "noframes": true, "noscript": true, "plaintext": true,
}

// elements whose content the tokenizer reads by other rules - CDATA, and
// a script's text closed by another end - which this scanner does not model
var foreignElements = map[string]bool{"svg": true, "math": true}

func isHTMLSpace(c byte) bool {
	return c == ' ' || c == '\t' || c == '\n' || c == '\f' || c == '\r'
}

func isASCIILetter(c byte) bool { return 'a' <= c && c <= 'z' || 'A' <= c && c <= 'Z' }

// asciiLower folds A-Z alone, as the tokenizer does: strings.ToLower folds
// unicode too, and `<İframe>` is no iframe to a browser
func asciiLower(s string) string {
	for i := 0; i < len(s); i++ {
		if 'A' <= s[i] && s[i] <= 'Z' {
			b := []byte(s)
			for j := i; j < len(b); j++ {
				if 'A' <= b[j] && b[j] <= 'Z' {
					b[j] += 'a' - 'A'
				}
			}
			return string(b)
		}
	}
	return s
}

// asciiEqualFold compares with A-Z folded and nothing else: EqualFold reads
// `ſ` as `s`, and `</ſcript` does not end a script in a browser
func asciiEqualFold(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := 0; i < len(a); i++ {
		x, y := a[i], b[i]
		if 'A' <= x && x <= 'Z' {
			x += 'a' - 'A'
		}
		if 'A' <= y && y <= 'Z' {
			y += 'a' - 'A'
		}
		if x != y {
			return false
		}
	}
	return true
}

// closeOfRawText is where the raw text of name ends: at `</name` followed by
// a space, a slash or `>`, the only end tag the tokenizer accepts. -1 when
// the text runs to the end of the document
func closeOfRawText(s, name string) int {
	needle := "</" + name
	for i := 0; i+len(needle) <= len(s); i++ {
		if s[i] != '<' || !asciiEqualFold(s[i:i+len(needle)], needle) {
			continue
		}
		next := i + len(needle)
		if next == len(s) || isHTMLSpace(s[next]) || s[next] == '/' || s[next] == '>' {
			return i
		}
	}
	return -1
}

// endOfComment is the index past the comment opened at s[0:4] == "<!--",
// as the tokenizer closes it: `<!-->` and `<!--->` at once, otherwise the
// first `-->` or `--!>`. -1 for a comment the document never closes
func endOfComment(s string) int {
	if strings.HasPrefix(s, "<!-->") {
		return 5
	}
	if strings.HasPrefix(s, "<!--->") {
		return 6
	}
	body := s[4:]
	end, n := strings.Index(body, "-->"), 3
	if bang := strings.Index(body, "--!>"); bang >= 0 && (end < 0 || bang < end) {
		end, n = bang, 4
	}
	if end < 0 {
		return -1
	}
	return 4 + end + n
}

// scanHTMLTags reads the start tags of html in order, quotes, case and
// comments the way the tokenizer of a browser does, and hands each to fn
// until fn returns false. A regular expression over the bytes disagrees with
// the browser exactly where it matters: `NONCE='x'`, `nonce=x`, a `>` inside
// a quoted value. Not a whole HTML parser - the few states a nonce, a src or
// a script's text can hide in - and it says so: understood is false where
// the document goes somewhere it does not model (foreign content, a script
// whose text opens a comment, which the browser reads as double-escaped), and
// a caller that must be exact refuses the document then.
func scanHTMLTags(html string, fn func(htmlTag) bool) (understood bool) {
	understood = true
	i := 0
	for i < len(html) {
		lt := strings.IndexByte(html[i:], '<')
		if lt < 0 {
			return understood
		}
		i += lt
		rest := html[i:]
		switch {
		case strings.HasPrefix(rest, "<!--"):
			end := endOfComment(rest)
			if end < 0 {
				return understood
			}
			i += end
			continue
		case strings.HasPrefix(rest, "<!") || strings.HasPrefix(rest, "<?") ||
			(strings.HasPrefix(rest, "</") && len(rest) > 2 && !isASCIILetter(rest[2]) && rest[2] != '>'):
			// a bogus comment, to the first '>': <!doctype>, <![CDATA[ in
			// html content, <?xml ...?>, </3>
			end := strings.IndexByte(rest, '>')
			if end < 0 {
				return understood
			}
			i += end + 1
			continue
		}
		end := strings.HasPrefix(rest, "</")
		at := i + 1
		if end {
			at = i + 2
		}
		if at >= len(html) || !isASCIILetter(html[at]) {
			i++
			continue
		}
		// the name runs to a space, a slash or the end of the tag
		j := at
		for j < len(html) && !isHTMLSpace(html[j]) && html[j] != '/' && html[j] != '>' {
			j++
		}
		tag := htmlTag{name: asciiLower(html[at:j])}
		// the attributes, each name to a space, '=', '/' or '>'; a value
		// quoted with either quote, or unquoted to a space or '>'. An end
		// tag's are read the same way, so a '>' in a quoted one does not end it
		for j < len(html) && html[j] != '>' {
			if isHTMLSpace(html[j]) || html[j] == '/' {
				j++
				continue
			}
			start := j
			j++
			for j < len(html) && !isHTMLSpace(html[j]) && html[j] != '/' && html[j] != '>' && html[j] != '=' {
				j++
			}
			a := htmlAttr{name: asciiLower(html[start:j]), bare: true}
			k := j
			for k < len(html) && isHTMLSpace(html[k]) {
				k++
			}
			if k < len(html) && html[k] == '=' {
				k++
				for k < len(html) && isHTMLSpace(html[k]) {
					k++
				}
				a.bare = false
				switch {
				case k < len(html) && (html[k] == '"' || html[k] == '\''):
					close := strings.IndexByte(html[k+1:], html[k])
					if close < 0 {
						return understood
					}
					a.value = html[k+1 : k+1+close]
					k += 1 + close + 1
				default:
					v := k
					for k < len(html) && !isHTMLSpace(html[k]) && html[k] != '>' {
						k++
					}
					a.value = html[v:k]
				}
				j = k
			}
			tag.attrs = append(tag.attrs, a)
		}
		if j >= len(html) {
			return understood
		}
		j++ // past '>'
		if end {
			i = j
			continue
		}
		// read on as html, which it is not: what is found is still
		// reported, and the caller is told it may be wrong
		if foreignElements[tag.name] {
			understood = false
		}
		if rawTextElements[tag.name] {
			close := closeOfRawText(html[j:], tag.name)
			if close < 0 {
				tag.text = html[j:]
			} else {
				tag.text = html[j : j+close]
			}
			// a comment opened in a script's text changes where the
			// browser ends it (the double-escaped states): not modelled
			if tag.name == "script" && strings.Contains(tag.text, "<!--") {
				understood = false
			}
			if !fn(tag) || close < 0 {
				return understood
			}
			j += close
		} else if !fn(tag) {
			return understood
		}
		i = j
	}
	return understood
}

// nonceValues is every nonce attribute the document's tags carry, in every
// spelling a browser reads; bare when one is written with no value. Two on
// one tag are two: the browser keeps the first, and a check that read only
// the first would be reading the browser's tie-break, not the author's intent.
func nonceValues(html string) (values []string, bare bool) {
	scanHTMLTags(html, func(t htmlTag) bool {
		for _, a := range t.attrs {
			if a.name == "nonce" {
				if a.bare {
					bare = true
				}
				values = append(values, a.value)
			}
		}
		return true
	})
	return values, bare
}

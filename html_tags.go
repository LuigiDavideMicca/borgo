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

// elements whose content is text up to their end tag, never markup
var rawTextElements = map[string]bool{
	"script": true, "style": true, "textarea": true, "title": true, "xmp": true,
	"iframe": true, "noembed": true, "noframes": true, "plaintext": true,
}

func isHTMLSpace(c byte) bool {
	return c == ' ' || c == '\t' || c == '\n' || c == '\f' || c == '\r'
}

func isASCIILetter(c byte) bool { return 'a' <= c && c <= 'z' || 'A' <= c && c <= 'Z' }

// scanHTMLTags reads the start tags of html in order, quotes, case and
// comments the way the tokenizer of a browser does, and hands each to fn
// until fn returns false. A regular expression over the bytes disagrees with
// the browser exactly where it matters: `NONCE='x'`, `nonce=x`, a `>` inside
// a quoted value. Not a whole HTML parser - the few states a nonce, a src or
// a script's text can hide in.
func scanHTMLTags(html string, fn func(htmlTag) bool) {
	i := 0
	for i < len(html) {
		lt := strings.IndexByte(html[i:], '<')
		if lt < 0 {
			return
		}
		i += lt
		if strings.HasPrefix(html[i:], "<!--") {
			end := strings.Index(html[i+4:], "-->")
			if end < 0 {
				return
			}
			i += 4 + end + 3
			continue
		}
		if i+1 >= len(html) || !isASCIILetter(html[i+1]) {
			i++
			continue
		}
		// the name runs to a space, a slash or the end of the tag
		j := i + 1
		for j < len(html) && !isHTMLSpace(html[j]) && html[j] != '/' && html[j] != '>' {
			j++
		}
		tag := htmlTag{name: strings.ToLower(html[i+1 : j])}
		// the attributes, each name to a space, '=', '/' or '>'; a value
		// quoted with either quote, or unquoted to a space or '>'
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
			a := htmlAttr{name: strings.ToLower(html[start:j]), bare: true}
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
					end := strings.IndexByte(html[k+1:], html[k])
					if end < 0 {
						return
					}
					a.value = html[k+1 : k+1+end]
					k += 1 + end + 1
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
			return
		}
		j++ // past '>'
		if rawTextElements[tag.name] {
			end := indexFold(html[j:], "</"+tag.name)
			if end < 0 {
				tag.text = html[j:]
				fn(tag)
				return
			}
			tag.text = html[j : j+end]
			j += end
		}
		if !fn(tag) {
			return
		}
		i = j
	}
}

// indexFold is strings.Index with an ascii needle compared without case
func indexFold(s, needle string) int {
	n := len(needle)
	for i := 0; i+n <= len(s); i++ {
		if strings.EqualFold(s[i:i+n], needle) {
			return i
		}
	}
	return -1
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

package migrate

import (
	"fmt"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// statement is one statement of a migration: its text as written, to be
// sent on its own, and its words in upper case with comments dropped and
// quoted text folded to one word, to be read
type statement struct {
	text  string
	words []string
	// where its text begins in the file
	from int
	// a byte outside every quote and comment that the reader will not vouch
	// for, named: a byte order mark that does not begin the file, white space
	// that is not the engine's
	odd string
	// it holds a variable outside every quote: sqlite's ?, :a, @a, #a and
	// $a, postgres's $1. A migration is given no values
	bound bool
}

// the bytes the reader below cares about
const (
	lineFeed       = 10
	carriageReturn = 13
	singleQuote    = 39
	doubleQuote    = 34
	backQuote      = 96
)

// split reads a migration as statements: comments dropped, quoted text kept
// whole - '...', "...", `...`, [...] and postgres's $tag$...$tag$ - and the
// text cut at the semicolons outside them. The body of a CREATE TRIGGER,
// whose BEGIN ... END holds semicolons of its own and is not a transaction,
// stays one statement with its END.
//
// What the template's runner learned is kept: a pattern over lines missed
// the spellings real files have - CRLF line ends, a comment after the
// semicolon, two statements on a line, END, which sqlite reads as COMMIT.
// And sqlite reads a statement only up to a NUL: COMMIT\x00; ran as COMMIT
// while the word read was not one, so the text ends at the first NUL.
//
// nested is postgres's reading: a comment holds comments of its own, and [ is
// an array's. sqlite's comment ends at the first */, and its [ quotes a name.
//
// A package's files are not read here: they have a grammar of their own
// (grammar.go). This reader only decides what the app's own files, which are
// sent whole, are refused for.
//
// Two more places where the two databases part, each of which once let a
// statement pass unread (a reader that ends a quote or a comment later than
// the database does reads a statement as text):
//   - $tag$...$tag$ opens only where a name cannot go on: a $ after a letter,
//     a digit, _ or another $ is part of that name, so b$a$ is a column
//   - postgres ends a -- comment at a carriage return as well as a line feed;
//     sqlite at the line feed alone
func split(sql string, nested bool) []statement {
	out, _ := splitWhole(sql, nested)
	return out
}

// splitWhole is split, and whether the text stops inside a comment that is
// never closed: a file cut off
func splitWhole(sql string, nested bool) ([]statement, bool) {
	if end := strings.IndexByte(sql, 0); end >= 0 {
		sql = sql[:end]
	}
	var out []statement
	var words strings.Builder
	start := 0
	inTrigger := false
	odd := ""
	bound := false
	cutOff := false
	// postgres: how many parentheses are open. A semicolon inside one ends no
	// statement - CREATE RULE .. DO ALSO (a; b) is one command, and psql too
	// sends nothing while a parenthesis is open
	depth := 0
	flush := func(end int) {
		var w []string
		if oldReader && nested {
			w = strings.Fields(strings.ToUpper(words.String()))
		} else {
			w = fields(words.String(), nested)
		}
		words.Reset()
		was, had := odd, bound
		odd, bound = "", false
		if len(w) == 0 {
			odd, bound = was, had
			// only comments, or nothing: no statement. What it held stays
			// with the next one, so a comment above a statement goes with it
			return
		}
		if inTrigger {
			last := &out[len(out)-1]
			last.text = strings.TrimSpace(sql[last.from:end])
			last.words = append(last.words, w...)
			if last.odd == "" {
				last.odd = was
			}
			last.bound = last.bound || had
			// the trigger's own END closes its body
			if len(w) == 1 && w[0] == "END" {
				inTrigger = false
			}
			start = end + 1
			return
		}
		out = append(out, statement{text: strings.TrimSpace(sql[start:end]), words: w, from: start, odd: was, bound: had})
		if oldReader {
			inTrigger = hadBody(w)
		} else {
			// BEGIN ATOMIC END: postgres takes a body with nothing in it, and
			// it is closed where it opens. Read as open, it took every
			// statement after it in the file for its own
			inTrigger = hasBody(w, nested) && !(nested && len(w) > 1 && w[len(w)-1] == "END" && w[len(w)-2] == "ATOMIC")
		}
		start = end + 1
	}
	for i := 0; i < len(sql); i++ {
		c := sql[i]
		switch {
		case c == '-' && i+1 < len(sql) && sql[i+1] == '-':
			for i < len(sql) && sql[i] != lineFeed && !(nested && sql[i] == carriageReturn) {
				i++
			}
			words.WriteByte(' ')
		case c == '/' && i+1 < len(sql) && sql[i+1] == '*':
			if i = commentEnd(sql, i, nested); i >= len(sql) {
				cutOff = true
			}
			words.WriteByte(' ')
		case (nested || oldReader) && c == '$' && !inName(sql, i) && dollarTag(sql[i:]) != "":
			tag := dollarTag(sql[i:])
			end := strings.Index(sql[i+len(tag):], tag)
			if end < 0 {
				i = len(sql)
			} else {
				i += len(tag) + end + len(tag) - 1
			}
			words.WriteString(" ' ")
		// sqlite quotes a name as [name] and `name` too. To postgres [ opens
		// an array, and what it holds is read as anything else is
		case c == singleQuote || c == doubleQuote || (!nested && (c == backQuote || c == '[')):
			closing := c
			if c == '[' {
				closing = ']'
			}
			// postgres's E'...' takes a backslash as an escape. Postgres's alone:
			// to sqlite e is a name and the quote after it an ordinary string,
			// which ends at its next quote, backslash or not (lang_expr: "C-style
			// escapes using the backslash character are not supported")
			//
			// And an e that ends a longer name is no E: in a$e'...' the name is a
			// type's and the string a plain one, to postgres, whose names hold $
			// and every byte from 0x80 up
			escapes := nested && c == singleQuote && i > 0 && (sql[i-1] == 'E' || sql[i-1] == 'e') && (i < 2 || !(wordByte(sql[i-2]) || sql[i-2] == '$' || sql[i-2] >= 0x80))
			if oldReader {
				escapes = c == singleQuote && i > 0 && (sql[i-1] == 'E' || sql[i-1] == 'e') && (i < 2 || !wordByte(sql[i-2]))
			}
			j := i + 1
			for j < len(sql) {
				if escapes && sql[j] == '\\' {
					j += 2
					continue
				}
				if sql[j] == closing {
					// a doubled quote is the quote itself
					if closing != ']' && j+1 < len(sql) && sql[j+1] == closing {
						j += 2
						continue
					}
					// postgres reads a string that goes on after a line end as
					// one constant, and an E string keeps its escapes there
					// (scan.l: quotecontinue). Read as a new, plain string, the
					// second piece ended at an escaped quote and the rest of
					// the file was read as text
					if next := continued(sql, j); escapes && !oldReader && next > 0 {
						j = next + 1
						continue
					}
					break
				}
				j++
			}
			// quoted text is one word, whatever it holds: ' for a string, q for
			// a name
			if c == singleQuote {
				words.WriteString(" ' ")
			} else {
				words.WriteString(" q ")
			}
			i = j
		case nested && !oldReader && c == '(':
			depth++
			words.WriteByte(c)
		case nested && !oldReader && c == ')':
			depth = max(depth-1, 0)
			words.WriteByte(c)
		case c == ';' && depth > 0:
			words.WriteByte(' ')
		case c == ';':
			flush(i)
		// sqlite's tokenizer takes the three bytes of U+FEFF where a token
		// begins for white space, anywhere in the text (tokenize.c, CC_BOM)
		case !nested && !oldReader && c == 0xEF && strings.HasPrefix(sql[i:], bom) && !glued(sql, i):
			if i > 0 {
				odd = "a byte order mark (U+FEFF) that does not begin the file"
			}
			words.WriteByte(' ')
			i += len(bom) - 1
		// a control byte is white space to one engine in one place and an
		// error in another - sqlite takes a vertical tab after a space for
		// more of the space, and alone for no token at all. No list of such
		// places is kept: it is read as white space, and not vouched for
		case !oldReader && (c < 0x20 || c == 0x7f) && c != '\t' && c != lineFeed && c != carriageReturn && c != '\f':
			if odd == "" {
				odd = fmt.Sprintf("the control byte 0x%02X outside every quote and comment", c)
			}
			words.WriteByte(' ')
		// sqlite's variables: ?, ?1, and :a, @a, #a, $a, whose name goes on
		// through :: and, once it has a letter, takes a ( and everything up
		// to the next ) that is no white space (tokenize.c, CC_VARNUM,
		// CC_DOLLAR, CC_VARALPHA; lang_expr.html, parameters). A $ that goes
		// on a name is that name's
		case !nested && !oldReader && (c == '?' || c == ':' || c == '@' || c == '#' || (c == '$' && !glued(sql, i))):
			bound = true
			j := i + 1
			for n := 0; c != '?' && j < len(sql); j++ {
				if wordByte(sql[j]) || sql[j] == '$' || sql[j] >= 0x80 {
					n++
				} else if sql[j] == '(' && n > 0 {
					for j++; j < len(sql) && sql[j] != ')' && !strings.ContainsRune(" \t\n\v\f\r", rune(sql[j])); j++ {
					}
					if j < len(sql) && sql[j] == ')' {
						j++
					}
					break
				} else if sql[j] == ':' && j+1 < len(sql) && sql[j+1] == ':' {
					j++
				} else {
					break
				}
			}
			for c == '?' && j < len(sql) && sql[j] >= '0' && sql[j] <= '9' {
				j++
			}
			words.WriteString(" ? ")
			i = j - 1
		// postgres's $1, where no name goes on and no dollar quote opens
		case nested && !oldReader && c == '$' && i+1 < len(sql) && sql[i+1] >= '0' && sql[i+1] <= '9' && !glued(sql, i):
			bound = true
			words.WriteByte(c)
		default:
			if c >= 0x80 && odd == "" && !oldReader {
				if r, _ := utf8.DecodeRuneInString(sql[i:]); r == 0xFEFF && i > 0 {
					odd = "a byte order mark (U+FEFF) that does not begin the file"
				} else if unicode.IsSpace(r) {
					odd = fmt.Sprintf("the character U+%04X, which looks like white space and which the database reads as a letter of a name", r)
				}
			}
			words.WriteByte(c)
		}
	}
	flush(len(sql))
	// what stands after the last statement is that statement's to answer for
	if len(out) > 0 {
		if last := &out[len(out)-1]; last.odd == "" {
			last.odd = odd
		}
		out[len(out)-1].bound = out[len(out)-1].bound || bound
	}
	return out, cutOff
}

// commentEnd is the last byte of the comment that begins at i, or the end of
// sql for one that is never closed
func commentEnd(sql string, i int, nested bool) int {
	depth := 1
	for i += 2; i+1 < len(sql); i++ {
		switch {
		case sql[i] == '*' && sql[i+1] == '/':
			i++
			if depth--; depth == 0 {
				return i
			}
		case nested && sql[i] == '/' && sql[i+1] == '*':
			i++
			depth++
		}
	}
	return len(sql)
}

// dollarTag is the $tag$ that opens postgres's dollar quoting at the start
// of s, or "": $$ or $ followed by a name and $. A $1 is a parameter. The
// name is postgres's: $é$ is a tag, and reading it as none once let the
// statements after it through unread.
func dollarTag(s string) string {
	if len(s) < 2 {
		return ""
	}
	if s[1] == '$' {
		return "$$"
	}
	if !(s[1] == '_' || (s[1] >= 'a' && s[1] <= 'z') || (s[1] >= 'A' && s[1] <= 'Z') || s[1] >= 0x80) {
		return ""
	}
	for j := 2; j < len(s); j++ {
		if s[j] == '$' {
			return s[:j+1]
		}
		// postgres takes every byte from 0x80 up as a letter of a name
		if !wordByte(s[j]) && s[j] < 0x80 {
			return ""
		}
	}
	return ""
}

// glued says whether the byte at i goes on a name that began before it: a
// letter, a digit, _, $ or a byte from 0x80 up stands right before it
func glued(sql string, i int) bool {
	return i > 0 && (wordByte(sql[i-1]) || sql[i-1] == '$' || sql[i-1] >= 0x80)
}

// inName says whether the $ at i is a letter of a name, as b$a$ is. After a
// number it is not: postgres ends 1 there and opens a dollar quote, and so it
// does after a parameter, $1$$
func inName(sql string, i int) bool {
	if !glued(sql, i) {
		return false
	}
	if oldReader {
		return true
	}
	from := i
	for glued(sql, from) {
		from--
	}
	word := sql[from:i]
	if word[0] == '$' {
		word = strings.TrimLeft(word[1:], "0123456789")
		return word != ""
	}
	return !(word[0] >= '0' && word[0] <= '9')
}

// continued is where the string that closed at j goes on, by postgres's
// rule: white space with a line end in it, -- comments among it, and then a
// quote. Or 0
func continued(sql string, j int) int {
	line := false
	for k := j + 1; k < len(sql); k++ {
		switch c := sql[k]; {
		case c == lineFeed || c == carriageReturn:
			line = true
		case c == ' ' || c == '\t' || c == '\f' || c == '\v':
		case c == '-' && k+1 < len(sql) && sql[k+1] == '-':
			for k < len(sql) && sql[k] != lineFeed && sql[k] != carriageReturn {
				k++
			}
			k--
		case c == singleQuote && line:
			return k
		default:
			return 0
		}
	}
	return 0
}

// fields cuts the reader's text into words and folds them to upper case as
// the engine does, and no further: its white space is the engine's - space,
// tab, line feed, carriage return and form feed, and postgres's vertical tab
// (scan.l: space; tokenize.c: CC_SPACE) - and only a to z are folded. Go's
// own strings.Fields and strings.ToUpper cut at a no-break space and made SUM
// of a name written with a long s, which to both engines are letters of a
// name like any byte from 0x80 up.
func fields(s string, nested bool) []string {
	var out []string
	b := []byte(s)
	from := -1
	for i := 0; i <= len(b); i++ {
		space := i == len(b) || b[i] == ' ' || b[i] == '\t' || b[i] == lineFeed || b[i] == carriageReturn || b[i] == '\f' || (nested && b[i] == '\v')
		if space {
			if from >= 0 {
				out = append(out, string(b[from:i]))
				from = -1
			}
			continue
		}
		if b[i] >= 'a' && b[i] <= 'z' {
			b[i] -= 'a' - 'A'
		}
		if from < 0 {
			from = i
		}
	}
	return out
}

// hadBody is hasBody as it was before the reviews, for the build that proves
// the engine refuses what such a reader let through (reader_old.go)
func hadBody(words []string) bool {
	if isTrigger(words) {
		return true
	}
	if len(words) < 2 || words[0] != "CREATE" {
		return false
	}
	at := 1
	if len(words) > 3 && words[1] == "OR" && words[2] == "REPLACE" {
		at = 3
	}
	if words[at] != "FUNCTION" && words[at] != "PROCEDURE" {
		return false
	}
	for i := at + 2; i < len(words); i++ {
		if words[i] == "ATOMIC" && words[i-1] == "BEGIN" {
			return true
		}
	}
	return false
}

func wordByte(c byte) bool {
	return c == '_' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
}

// by the grammar, CREATE [TEMP|TEMPORARY] TRIGGER ... BEGIN: a column, table
// or index named trigger once stepped over every COMMIT after it, and so did
// a trigger of postgres, which calls a function and has no body to end
func isTrigger(words []string) bool {
	if len(words) < 2 || words[0] != "CREATE" {
		return false
	}
	if words[1] == "TEMP" || words[1] == "TEMPORARY" {
		words = words[1:]
	}
	if len(words) < 2 || words[1] != "TRIGGER" {
		return false
	}
	if oldReader {
		return slices.Contains(words, "BEGIN")
	}
	// WHEN (..)BEGIN: sqlite needs no space after the parenthesis
	return slices.ContainsFunc(words, func(w string) bool { return w == "BEGIN" || strings.HasSuffix(w, ")BEGIN") })
}

// hasBody is a statement whose text goes on past its first semicolon, to an
// END of its own: a trigger, and a function or a procedure with the SQL
// standard's body, BEGIN ATOMIC ... END, which Postgres has had since 14.
// Its BEGIN and its END are no transaction's.
//
// By the grammar, CREATE [OR REPLACE] FUNCTION|PROCEDURE: the word function
// among the first few once made a body of a table with a column called
// function and one of the type atomic, and every statement after it in the
// file - a COMMIT among them - was stepped over as that body's
//
// Each in its own engine, nested being postgres's reading: a trigger of
// postgres has no body, whatever its table is called, and sqlite has no
// function. And BEGIN ATOMIC outside every parenthesis: inside one, begin is
// a parameter's name and atomic its type.
func hasBody(words []string, nested bool) bool {
	if !nested {
		return isTrigger(words)
	}
	if len(words) < 2 || words[0] != "CREATE" {
		return false
	}
	at := 1
	if len(words) > 3 && words[1] == "OR" && words[2] == "REPLACE" {
		at = 3
	}
	if words[at] != "FUNCTION" && words[at] != "PROCEDURE" {
		return false
	}
	depth := strings.Count(words[at], "(") - strings.Count(words[at], ")")
	for i := at + 1; i < len(words); i++ {
		if i > at+1 && depth == 0 && words[i] == "ATOMIC" && words[i-1] == "BEGIN" {
			return true
		}
		depth += strings.Count(words[i], "(") - strings.Count(words[i], ")")
	}
	return false
}

// ownsTransaction is the first statement that begins or ends a transaction,
// or "": the runner owns it. A COMMIT in a file ended the runner's half way,
// and a failure after it left the first half applied and unrecorded - every
// later boot failed on "table already exists".
func ownsTransaction(statements []statement) string {
	for _, s := range statements {
		switch s.words[0] {
		case "BEGIN", "COMMIT", "END", "ROLLBACK", "SAVEPOINT", "RELEASE", "ABORT":
			return strings.Join(s.words, " ")
		case "START":
			if len(s.words) > 1 && s.words[1] == "TRANSACTION" {
				return strings.Join(s.words, " ")
			}
		}
	}
	return ""
}

// copiesFromStdin says whether a statement is postgres's COPY .. FROM STDIN
func copiesFromStdin(s statement) bool {
	if s.words[0] != "COPY" {
		return false
	}
	w := cut(s.words)
	for i := 1; i+1 < len(w); i++ {
		if w[i] == "FROM" && w[i+1] == "STDIN" {
			return true
		}
	}
	return false
}

// concurrent says whether a statement is one postgres refuses inside a
// transaction block because it is built concurrently: CREATE [UNIQUE] INDEX
// CONCURRENTLY, DROP INDEX CONCURRENTLY, REINDEX ... CONCURRENTLY, ALTER
// TABLE ... DETACH PARTITION ... CONCURRENTLY
func concurrent(s statement) bool {
	w := s.words
	has := false
	for _, word := range w {
		if word == "CONCURRENTLY" {
			has = true
			break
		}
	}
	if !has {
		return false
	}
	switch w[0] {
	case "CREATE", "DROP", "REINDEX":
		return true
	case "ALTER":
		for _, word := range w {
			if word == "DETACH" {
				return true
			}
		}
	}
	return false
}

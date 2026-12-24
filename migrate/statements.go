package migrate

import (
	"slices"
	"strings"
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
// Two more places where the two databases part, each of which once let a
// statement pass unread (a reader that ends a quote or a comment later than
// the database does reads a statement as text):
//   - $tag$...$tag$ opens only where a name cannot go on: a $ after a letter,
//     a digit, _ or another $ is part of that name, so b$a$ is a column
//   - postgres ends a -- comment at a carriage return as well as a line feed;
//     sqlite at the line feed alone
func split(sql string, nested bool) []statement {
	return splitAs(sql, nested, true)
}

// splitAs is split with the dollar quote on or off. sqlite has no such
// quote: its $a$ is a parameter, and what stands between two of them is
// statements. The app's own files are read as they always were, with the
// quote in both dialects - they are sent whole, and the reading only decides
// what they are refused for. A package's file is read as its database reads
// it (packageStatements), because that reading is what is checked and sent.
func splitAs(sql string, nested, dollar bool) []statement {
	return readSQL(sql, nested, dollar, nil)
}

// unread is the first place of a package's file where the reader cannot
// prove that it reads what the database reads
type unread struct {
	at  int
	why string
}

// readSQL is the reader itself. With strict it also notes the first place that
// a package's file may not hold (packageStatements has the rule).
func readSQL(sql string, nested, dollar bool, strict *unread) []statement {
	odd := func(at int, why string) {
		if strict != nil && strict.why == "" {
			strict.at, strict.why = at, why
		}
	}
	if end := strings.IndexByte(sql, 0); end >= 0 {
		odd(end, "holds a NUL byte, where sqlite stops reading and postgres does not")
		sql = sql[:end]
	}
	if strict != nil && !utf8.ValidString(sql) {
		at := 0
		for at < len(sql) {
			r, size := utf8.DecodeRuneInString(sql[at:])
			if r == utf8.RuneError && size == 1 {
				break
			}
			at += size
		}
		odd(at, "is not UTF-8")
	}
	var out []statement
	var words strings.Builder
	start := 0
	inTrigger := false
	flush := func(end int) {
		w := strings.Fields(strings.ToUpper(words.String()))
		words.Reset()
		if len(w) == 0 {
			// only comments, or nothing: no statement. What it held stays
			// with the next one, so a comment above a statement goes with it
			return
		}
		if inTrigger {
			last := &out[len(out)-1]
			last.text = strings.TrimSpace(sql[last.from:end])
			last.words = append(last.words, w...)
			// the trigger's own END closes its body
			if len(w) == 1 && w[0] == "END" {
				inTrigger = false
			}
			start = end + 1
			return
		}
		out = append(out, statement{text: strings.TrimSpace(sql[start:end]), words: w, from: start})
		inTrigger = hasBody(w)
		start = end + 1
	}
	for i := 0; i < len(sql); i++ {
		c := sql[i]
		switch {
		case c == '-' && i+1 < len(sql) && sql[i+1] == '-':
			for i < len(sql) && sql[i] != lineFeed && !(nested && sql[i] == carriageReturn) {
				if sql[i] == carriageReturn && !(i+1 < len(sql) && sql[i+1] == lineFeed) {
					odd(i, "holds a carriage return with no line feed after it, where postgres ends a -- comment and sqlite does not")
				}
				i++
			}
			if i < len(sql) && sql[i] == carriageReturn && !(i+1 < len(sql) && sql[i+1] == lineFeed) {
				odd(i, "holds a carriage return with no line feed after it, where postgres ends a -- comment and sqlite does not")
			}
			words.WriteByte(' ')
		case c == '/' && i+1 < len(sql) && sql[i+1] == '*':
			from := i
			i = commentEnd(sql, i, nested)
			if i >= len(sql) {
				odd(from, "opens a /* comment that is never closed")
			} else if strings.Contains(sql[from+2:i+1], "/*") {
				odd(from, "holds a /* comment inside a /* comment, which postgres reads as one comment and sqlite ends at the first */")
			}
			words.WriteByte(' ')
		case dollar && c == '$' && !(i > 0 && (wordByte(sql[i-1]) || sql[i-1] == '$' || sql[i-1] >= 0x80)) && dollarTag(sql[i:]) != "":
			tag := dollarTag(sql[i:])
			if strings.IndexFunc(tag, func(r rune) bool { return r >= 0x80 }) >= 0 {
				odd(i, "opens a $tag$ quote whose tag holds a letter outside ASCII")
			}
			end := strings.Index(sql[i+len(tag):], tag)
			if end < 0 {
				odd(i, "opens a "+tag+" quote that is never closed")
				i = len(sql)
			} else {
				i += len(tag) + end + len(tag) - 1
			}
			words.WriteString(" q ")
		case c == '$':
			// a parameter ($1, sqlite's $name), a $ inside a name, and to
			// sqlite everything that postgres reads as a $tag$ quote
			odd(i, "holds a $ outside a string that opens no $tag$ quote of postgres - a parameter, or a $ inside a name")
			words.WriteByte(c)
		// sqlite quotes a name as [name] and `name` too. To postgres [ opens
		// an array, and what it holds is read as anything else is
		case c == singleQuote || c == doubleQuote || (!nested && (c == backQuote || c == '[')):
			closing := c
			if c == '[' {
				closing = ']'
			}
			if c == '[' || c == backQuote {
				odd(i, "quotes a name with "+string(c)+", which only sqlite reads as a quote")
			}
			if (c == singleQuote || c == doubleQuote) && i > 1 && sql[i-1] == '&' && (sql[i-2] == 'U' || sql[i-2] == 'u') {
				odd(i, "holds a U& quote, whose escapes only postgres reads")
			}
			// postgres's E'...' takes a backslash as an escape; to sqlite the
			// e is a name and the backslash a character like any other. The
			// app's own files, which are sent whole, are read as they always
			// were: with the escape in both
			escapes := (nested || strict == nil) && c == singleQuote && i > 0 && (sql[i-1] == 'E' || sql[i-1] == 'e') && (i < 2 || !wordByte(sql[i-2]))
			j := i + 1
			for j < len(sql) {
				if escapes && sql[j] == '\\' {
					j += 2
					continue
				}
				if sql[j] == '\\' {
					odd(j, "holds a backslash in a quote, which postgres reads as an escape under standard_conforming_strings = off and sqlite never does")
				}
				if sql[j] == closing {
					// a doubled quote is the quote itself
					if closing != ']' && j+1 < len(sql) && sql[j+1] == closing {
						j += 2
						continue
					}
					break
				}
				j++
			}
			if j >= len(sql) {
				odd(i, "opens a quote that is never closed")
			}
			// quoted text is one word, whatever it holds
			words.WriteString(" q ")
			i = j
		case c == ';':
			flush(i)
		default:
			switch {
			case c >= 0x80:
				odd(i, "holds a character outside ASCII outside a string and a comment")
			case c == '\\':
				odd(i, "holds a backslash outside a string")
			case c == backQuote:
				odd(i, "holds a `, which sqlite reads as a quote and postgres as an operator")
			case c == carriageReturn && !(i+1 < len(sql) && sql[i+1] == lineFeed):
				odd(i, "holds a carriage return with no line feed after it")
			case c < ' ' && c != '\t' && c != lineFeed && c != carriageReturn:
				odd(i, "holds a control character")
			}
			words.WriteByte(c)
		}
	}
	flush(len(sql))
	return out
}

// packageStatements is a package's file as dialect's own reader cuts it, and
// the first place, if any, where the file holds what a package's file may
// not: the reader has four times ended a quote or a comment where the
// database did not, so what it cannot prove that both read alike is refused
// rather than read. Outside a string, a quoted name and a comment:
//
//   - a byte outside ASCII, a backslash, a backquote, a control character
//   - a $ that does not open a $tag$ quote of postgres with an ASCII tag (a
//     parameter, a $ inside a name; to sqlite, every $)
//
// and anywhere: a NUL, text that is not UTF-8, a carriage return with no
// line feed after it outside a string, a backslash in '...' or "..." (in
// postgres's E'...' it is the escape it says it is), a U& quote, a comment
// inside a /* comment, [name] and `name`, and a quote or a comment that is
// never closed.
func packageStatements(body string, dialect Dialect) ([]statement, *unread) {
	var strict unread
	statements := readSQL(body, dialect == Postgres, dialect == Postgres, &strict)
	if strict.why == "" {
		return statements, nil
	}
	return statements, &strict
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
	return len(words) > 1 && words[1] == "TRIGGER" && slices.Contains(words, "BEGIN")
}

// hasBody is a statement whose text goes on past its first semicolon, to an
// END of its own: a trigger, and a function or a procedure with the SQL
// standard's body, BEGIN ATOMIC ... END, which Postgres has had since 14.
// Its BEGIN and its END are no transaction's
func hasBody(words []string) bool {
	if isTrigger(words) {
		return true
	}
	if len(words) < 2 || words[0] != "CREATE" {
		return false
	}
	routine := false
	for i, w := range words[1:] {
		if i < 3 && (w == "FUNCTION" || w == "PROCEDURE") {
			routine = true
		}
		if routine && w == "ATOMIC" && words[i] == "BEGIN" {
			return true
		}
	}
	return false
}

// ownsTransaction is the first statement that begins or ends a transaction,
// or "": the runner owns it. A COMMIT in a file ended the runner's half way,
// and a failure after it left the first half applied and unrecorded - every
// later boot failed on "table already exists".
func ownsTransaction(statements []statement) string {
	for _, s := range statements {
		if hasBody(s.words) {
			continue
		}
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

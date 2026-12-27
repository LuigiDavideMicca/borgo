package migrate

import (
	"slices"
	"strings"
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
	if end := strings.IndexByte(sql, 0); end >= 0 {
		sql = sql[:end]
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
		inTrigger = hasBody(w, nested)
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
			i = commentEnd(sql, i, nested)
			words.WriteByte(' ')
		case nested && c == '$' && !(i > 0 && (wordByte(sql[i-1]) || sql[i-1] == '$' || sql[i-1] >= 0x80)) && dollarTag(sql[i:]) != "":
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
			escapes := nested && c == singleQuote && i > 0 && (sql[i-1] == 'E' || sql[i-1] == 'e') && (i < 2 || !wordByte(sql[i-2]))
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
		case c == ';':
			flush(i)
		default:
			words.WriteByte(c)
		}
	}
	flush(len(sql))
	return out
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

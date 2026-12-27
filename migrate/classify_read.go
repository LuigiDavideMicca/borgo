package migrate

import "strings"

// What Classify reads in every statement, whatever its first word: the
// functions it calls, a DELETE or an UPDATE it holds, and the acknowledgment
// written above it.

// lit is the word the splitter leaves for a string - '...' and $$...$$ - and
// "Q" the one for a quoted name: "...", and sqlite's [...] and `...`
const lit = "'"

// The functions a statement may call without the reader calling it unknown: a
// closed list of the engines' own, each documented to compute a value from
// its arguments or from the clock and to change nothing. Anything else - a
// function of the app's, of an extension, or one of the engine's that this
// list does not hold - is "calls a function that was not read".
//
// Postgres (docs/18): functions-string (lower, upper, length, char_length,
// replace, trim, btrim, substring, concat, md5), functions-math (abs, floor,
// ceil, round, random), functions-conditional (coalesce, nullif, greatest,
// least), functions-aggregate (count, max, min, sum, avg), functions-datetime
// (now, transaction_timestamp, statement_timestamp, clock_timestamp),
// functions-uuid (gen_random_uuid, uuidv4, uuidv7), functions-admin
// (current_setting, which reads a setting), and functions-sequence's nextval,
// which advances a sequence as a serial column's default does, and currval
// and timeofday, which xfunc-volatility names as functions whose value changes. setval is not
// here: it sets one.
//
// A name is looked up in pg_catalog first unless the search_path says
// otherwise, and a function of the app's with one of these names and other
// argument types is the app's: the reader reads the name.
var listedPostgres = words("LOWER UPPER LENGTH CHAR_LENGTH REPLACE TRIM BTRIM SUBSTRING CONCAT MD5 ABS FLOOR CEIL ROUND RANDOM COALESCE NULLIF GREATEST LEAST COUNT MAX MIN SUM AVG NOW TRANSACTION_TIMESTAMP STATEMENT_TIMESTAMP CLOCK_TIMESTAMP GEN_RANDOM_UUID UUIDV4 UUIDV7 CURRENT_SETTING NEXTVAL CURRVAL TIMEOFDAY")

// SQLite: lang_corefunc (abs, coalesce, ifnull, length, lower, upper, nullif,
// replace, round, substr, trim, random, and max and min of several
// arguments), lang_aggfunc (count, max, min, sum, avg, total, group_concat).
// load_extension is on the first page too, and is not here
var listedSQLite = words("ABS COALESCE IFNULL LENGTH LOWER UPPER NULLIF REPLACE ROUND SUBSTR TRIM RANDOM MAX MIN COUNT SUM AVG TOTAL GROUP_CONCAT")

// the words that stand before a parenthesis and call nothing: keywords, and
// the types written with a length
var notCalls = words("IN VALUES EXISTS AND OR NOT KEY UNIQUE CHECK AS ON USING SELECT FROM WHERE SET DEFAULT BY OVER ANY ALL SOME WHEN THEN ELSE CASE RETURNING UNION EXCEPT INTERSECT INCLUDE WITH FILTER LATERAL JOIN CAST DISTINCT HAVING LIMIT OFFSET ARRAY ROW EXTRACT CONFLICT ENUM RANGE LIST HASH TO GROUP IDENTITY ADD COLUMN VARCHAR CHAR CHARACTER VARYING NUMERIC DECIMAL TIMESTAMP TIMESTAMPTZ TIME TIMETZ BIT VARBIT FLOAT INTERVAL IS LIKE ILIKE BETWEEN RECURSIVE MATERIALIZED ONLY EXCLUDE PARTITION ALWAYS STORED")

func words(list string) map[string]bool {
	out := map[string]bool{}
	for _, w := range strings.Fields(list) {
		out[w] = true
	}
	return out
}

// lastWord is the name a token ends in - "A=F" ends in F, "1+PG_CATALOG.LOWER"
// in PG_CATALOG.LOWER - or "" for one that ends in anything else
func lastWord(t string) string {
	i := len(t)
	for i > 0 && (identByte(t[i-1]) || t[i-1] == '.' || t[i-1] == '$' || t[i-1] >= 0x80) {
		i--
	}
	return t[i:]
}

// unlisted is the first function tok calls that is not in the engine's list,
// or "". A name before a parenthesis is a call unless it is a keyword, a type
// or the table a statement names there: CREATE TABLE t (, INSERT INTO t (,
// REFERENCES t (, and in an index ON t ( and USING method (
func unlisted(tok []string, d Dialect) string {
	listed := listedSQLite
	if d == Postgres {
		listed = listedPostgres
	}
	index := false
	if at(tok, 0) == "CREATE" {
		for _, t := range tok[1:min(len(tok), 4)] {
			index = index || t == "INDEX"
		}
	}
	for i := 1; i < len(tok); i++ {
		if tok[i] != "(" {
			continue
		}
		prev := tok[i-1]
		if prev == "Q" {
			switch at(tok, i-2) {
			case "TABLE", "INTO", "REFERENCES", "VIEW", "EXISTS":
				continue
			case "ON", "USING":
				if index {
					continue
				}
			}
			return "a quoted name"
		}
		name := lastWord(prev)
		if name == "" || !identStart(name[0]) && name[0] < 0x80 {
			continue
		}
		if name == prev {
			switch at(tok, i-2) {
			case "TABLE", "INTO", "REFERENCES", "VIEW", "EXISTS":
				continue
			case "ON", "USING":
				if index {
					continue
				}
			case ".":
				return name
			}
		}
		if d == Postgres {
			name = strings.TrimPrefix(name, "PG_CATALOG.")
		}
		if notCalls[name] && name == prev || listed[name] {
			continue
		}
		return strings.ToLower(name)
	}
	return ""
}

// everywhere is what a statement holds besides what its first words say: a
// DELETE or an UPDATE inside it, and a function the reader has not read. had
// is what the statement's own rule found
func everywhere(tok []string, d Dialect, had []finding) []finding {
	var found []finding
	first, second := at(tok, 0), at(tok, 1)
	if second == "OR" && at(tok, 2) == "REPLACE" {
		second = at(tok, 3)
	}
	if second == "TEMP" || second == "TEMPORARY" {
		second = at(tok, 2)
	}
	defines := first == "CREATE" && (second == "FUNCTION" || second == "PROCEDURE" || second == "TRIGGER" || second == "AGGREGATE" || second == "RULE" || second == "POLICY")
	switch first {
	case "GRANT", "REVOKE", "COMMENT":
		return nil
	case "DELETE", "UPDATE", "WITH":
		// their own rule has looked
	default:
		// a statement that holds a query holds what the query's WITH does
		if !defines {
			found = append(found, unfiltered(tok, d)...)
		}
	}
	if d == SQLite && (first == "INSERT" || first == "UPDATE" || first == "DELETE" || first == "REPLACE") {
		for _, t := range tok {
			switch lastWord(t) {
			case "SQLITE_MASTER", "SQLITE_SCHEMA", "SQLITE_TEMP_MASTER", "SQLITE_TEMP_SCHEMA", "MAIN.SQLITE_MASTER", "MAIN.SQLITE_SCHEMA":
				return append(found, finding{Unknown, "schema-table", "the statement writes the table sqlite keeps its schema in"})
			}
		}
	}
	for _, f := range had {
		if f.class == Unknown {
			return found
		}
	}
	// a function or a trigger defined runs nothing now
	if defines {
		return found
	}
	if name := unlisted(tok, d); name != "" {
		found = append(found, finding{Unknown, "calls-function", "the statement calls " + name + ", a function that was not read: what it does is not known. The functions the reader takes as computing a value and no more are a closed list of the engine's own"})
	}
	return found
}

// what a WHERE was read to be
const (
	filters = iota
	// names no column: the same for every row
	filtersNothing
	// could not be told
	unread
)

// lexemes cuts the words of a condition into names, numbers and runs of
// operator characters: "ID=ID" is three
func lexemes(cond []string) []string {
	var out []string
	for _, t := range cond {
		if t == lit || t == "Q" || t == "(" || t == ")" || t == "," {
			out = append(out, t)
			continue
		}
		for i := 0; i < len(t); {
			j := i
			name := identByte(t[i]) || t[i] == '.' || t[i] == '$' || t[i] >= 0x80
			for j < len(t) && name == (identByte(t[j]) || t[j] == '.' || t[j] == '$' || t[j] >= 0x80) {
				j++
			}
			out = append(out, t[i:j])
			i = j
		}
	}
	return out
}

// where reads a condition: does it name a column, so that it can be true of
// one row and false of another. A string is no column, a function called is
// none, a keyword is none. A column compared with itself, and a column that
// is null or is not, filter nothing. Whether a condition that does name a
// column is ever false is not decided: WHERE id > 0 is taken as a filter.
//
// To sqlite "..." is a name where a column of that name exists and a string
// where none does (lang_keywords), which a file does not say: a condition
// with nothing else in it is unread there. So is one longer than a few
// hundred words, so that a file cannot be made to cost its length squared.
func where(cond []string, d Dialect) int {
	if len(cond) > 256 {
		return unread
	}
	lex := lexemes(cond)
	columns := map[string]bool{}
	quoted := false
	for i, w := range lex {
		switch {
		case w == "Q":
			if d == Postgres {
				columns["Q"] = true
			}
			quoted = true
		case w == lit || w == "(" || w == ")" || w == ",":
		case w[0] >= 0x80:
			columns[w] = true
		case !identStart(w[0]):
		case notColumns[w] || at(lex, i+1) == "(":
		// the letter before a string's quote: E'..', B'..', X'..', N'..', U&'..'
		case len(w) == 1 && (at(lex, i+1) == lit || (w == "U" && at(lex, i+1) == "&" && at(lex, i+2) == lit)):
		default:
			columns[w] = true
		}
	}
	if len(columns) == 0 {
		if quoted {
			return unread
		}
		return filtersNothing
	}
	if len(columns) > 1 || quoted && d == SQLite {
		return filters
	}
	// one column: is it only held against itself
	for i, w := range lex {
		if !columns[w] {
			continue
		}
		if len(lex) == 1 {
			// sqlite's rowid is never 0 for a row a table was given: WHERE rowid
			switch w {
			case "ROWID", "_ROWID_", "OID":
				return filtersNothing
			}
		}
		switch at(lex, i+1) {
		case "=", "==", ">=", "<=":
			if at(lex, i+2) == w {
				return filtersNothing
			}
		case "IS":
			// x IS NULL OR x IS NOT NULL, either way round
			rest := strings.Join(lex[i+1:], " ")
			if strings.HasPrefix(rest, "IS NOT NULL OR "+w+" IS NULL") || strings.HasPrefix(rest, "IS NULL OR "+w+" IS NOT NULL") {
				return filtersNothing
			}
		}
	}
	return filters
}

// pinned reads the comment lines directly above a statement - above is the
// text between the statement before it and its first word - for the classes
// the developer acknowledges: -- borgo: <class>, <reason>. Only lines that
// begin with --, read upward from the statement to the first line that is
// neither one of them nor blank: one in a block comment, in a string, or
// beside the statement before, is text. The lines that read like one and are
// none are returned with their place.
func pinned(above string, first bool, line int) (map[Class]string, []Ignored) {
	acks := map[Class]string{}
	var ignored []Ignored
	lines := strings.Split(above, "\n")
	// the last piece is what stands before the statement on its own line
	if strings.TrimSpace(lines[len(lines)-1]) != "" {
		return acks, strays(lines, 0, len(lines), first, line)
	}
	top := len(lines) - 1
	for top > 0 {
		l := strings.TrimSpace(lines[top-1])
		if l != "" && !strings.HasPrefix(l, "--") {
			break
		}
		// the first piece is the rest of the line the statement before ends on
		if top-1 == 0 && !first && l != "" {
			break
		}
		top--
	}
	for i := top; i < len(lines)-1; i++ {
		class, reason, is := acknowledgment(lines[i])
		if !is {
			continue
		}
		at := line - (len(lines) - 1 - i)
		switch {
		case class == "":
			ignored = append(ignored, Ignored{Line: at, Text: strings.TrimSpace(lines[i]), Why: "is written `-- borgo: <class>, <reason>`, with a class of destructive, blocking, incompatible or unknown, a comma and a reason"})
		default:
			acks[class] = reason
		}
	}
	return acks, append(ignored, strays(lines, 0, top, first, line)...)
}

// strays is the lines of lines[from:to] that begin like an acknowledgment and
// stand where none is read
func strays(lines []string, from, to int, first bool, line int) []Ignored {
	var out []Ignored
	for i := from; i < to && i < len(lines); i++ {
		if _, _, is := acknowledgment(lines[i]); is {
			out = append(out, Ignored{Line: line - (len(lines) - 1 - i), Text: strings.TrimSpace(lines[i]), Why: "is not directly above a statement: an acknowledgment covers the statement that begins on the next line"})
		}
	}
	return out
}

// acknowledgment reads one line: is says it begins -- borgo:, and class is ""
// where what follows is no class and a reason
func acknowledgment(line string) (class Class, reason string, is bool) {
	line = strings.TrimSpace(line)
	if !strings.HasPrefix(line, "--") {
		return "", "", false
	}
	rest := strings.TrimSpace(strings.TrimLeft(line, "-"))
	if len(rest) < 6 || !strings.EqualFold(rest[:6], "borgo:") {
		return "", "", false
	}
	word, reason, _ := strings.Cut(rest[6:], ",")
	reason = strings.TrimSpace(reason)
	switch c := Class(strings.ToLower(strings.TrimSpace(word))); c {
	case Destructive, Blocking, Incompatible, Unknown:
		if reason != "" {
			return c, reason, true
		}
	}
	return "", "", true
}

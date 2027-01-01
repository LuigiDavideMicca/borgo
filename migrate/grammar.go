package migrate

import (
	"strings"
)

// The migrations of a package are not read the way the app's are. Three
// reviews found five ways to make a reader that tried to follow arbitrary
// SQL end a quote, a comment or a statement where the database did not, so
// that reader is gone. What stands here is a grammar of its own: a file is
// accepted only when the whole of it is tokens of a short fixed list, and
// every statement parses, token by token to its semicolon and with nothing
// left over, as one of a short list of forms. Whatever is not a token is a
// refusal, and whatever is not one of the forms is a refusal: nothing is
// skipped, and no statement can hold another.
//
// The forms are definitions of the package's own tables and indexes and
// nothing else: create, alter and drop. No form reads or writes a row, so
// there is no select, no insert, no update and no delete, and no query can
// stand inside another form; a package that has rows to write writes them
// in Go, where the app can read what it does.
//
// The list of tokens and forms is in docs/packages.md, and that list is the
// documentation of this file. It is a reader, not a sandbox: a package's Go
// code runs in the app's process with the app's database handle.

type tokenKind int

const (
	identToken  tokenKind = iota // kit_notes
	quotedToken                  // "order", the name of a column
	numberToken                  // 12, 0.5
	stringToken                  // 'text'
	punctToken                   // ( ) , ; . = < > <= >= <> != + - * / ||
)

// token is one token of a package's file, as it is written
type token struct {
	kind tokenKind
	text string
	// an identifier in upper case, to compare with the grammar's words
	up string
	at int
}

// refusal is the first place of a package's file that is not of the grammar
type refusal struct {
	at  int
	why string
	// the statement is of the grammar and names something that is not the package's
	notOwn bool
}

func identStart(c byte) bool {
	return c == '_' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
}

func digit(c byte) bool { return c >= '0' && c <= '9' }

func identByte(c byte) bool { return identStart(c) || digit(c) }

// the bytes operators are made of, and the operators there are. A run of
// these bytes is one operator of the list or it is refused: postgres reads
// the longest run as one operator (||- is one), so two written together are
// never read here as two
const operatorBytes = "=<>!+-*/|"

var operators = map[string]bool{"=": true, "<": true, ">": true, "<=": true, ">=": true, "<>": true, "!=": true, "+": true, "-": true, "*": true, "/": true, "||": true}

// a name of postgres is 63 bytes; a longer one is cut there, and would no
// longer be the name that was read
const longestName = 63

// tokenize reads a package's file as tokens, or says where it holds
// something that is none. There is no other reading: no block comment, no
// dollar quote, no escape, no prefix before a quote, no parameter.
func tokenize(sql string) ([]token, *refusal) {
	var out []token
	no := func(at int, why string) ([]token, *refusal) { return nil, &refusal{at: at, why: why} }
	// white space is a space, a tab, a line feed, and a carriage return that a line feed follows
	space := func(i int) (bool, string) {
		c := sql[i]
		switch {
		case c == ' ' || c == '\t' || c == lineFeed:
			return true, ""
		case c == carriageReturn:
			if i+1 < len(sql) && sql[i+1] == lineFeed {
				return true, ""
			}
			return false, "holds a carriage return with no line feed after it"
		case c == 0:
			return false, "holds a NUL byte"
		case c >= 0x80:
			return false, "holds a byte outside ASCII"
		case c < ' ' || c == 0x7f:
			return false, "holds a control character"
		}
		return false, ""
	}
	for i := 0; i < len(sql); {
		c := sql[i]
		if ok, why := space(i); ok {
			i++
			continue
		} else if why != "" {
			return no(i, why)
		}
		switch {
		case c == '-' && i+1 < len(sql) && sql[i+1] == '-':
			// a comment, to the end of its line
			for i < len(sql) && sql[i] != lineFeed {
				if ok, why := space(i); !ok && why != "" {
					return no(i, why+" in a comment")
				}
				i++
			}
		case identStart(c):
			j := i
			for j < len(sql) && identByte(sql[j]) {
				j++
			}
			if j-i > longestName {
				return no(i, "holds a name longer than 63 characters, where postgres cuts it")
			}
			if j < len(sql) && (sql[j] == singleQuote || sql[j] == doubleQuote) {
				return no(i, "holds a letter directly before a quote, which the databases read as a kind of string (E'', B'', X'', N'', U&'') each in its own way")
			}
			if j+1 < len(sql) && sql[j] == '&' && (sql[j+1] == singleQuote || sql[j+1] == doubleQuote) {
				return no(i, "holds a U& quote, whose escapes only postgres reads")
			}
			out = append(out, token{kind: identToken, text: sql[i:j], up: strings.ToUpper(sql[i:j]), at: i})
			i = j
		case digit(c):
			j := i
			for j < len(sql) && digit(sql[j]) {
				j++
			}
			if j+1 < len(sql) && sql[j] == '.' && digit(sql[j+1]) {
				j++
				for j < len(sql) && digit(sql[j]) {
					j++
				}
			}
			if j < len(sql) && (identByte(sql[j]) || sql[j] == '.' || sql[j] == singleQuote || sql[j] == doubleQuote) {
				return no(i, "holds a number with something written directly after it: a number is digits, or digits, a point and digits (1from is two words to postgres before 15 and an error after)")
			}
			if j-i > 30 {
				return no(i, "holds a number longer than 30 characters")
			}
			out = append(out, token{kind: numberToken, text: sql[i:j], at: i})
			i = j
		case c == singleQuote:
			j := i + 1
			for {
				if j >= len(sql) {
					return no(i, "opens a string that is never closed")
				}
				if sql[j] == singleQuote {
					if j+1 < len(sql) && sql[j+1] == singleQuote {
						j += 2
						continue
					}
					break
				}
				if sql[j] == '\\' {
					return no(j, "holds a backslash in a string, which postgres reads as an escape under standard_conforming_strings = off")
				}
				// white space between tokens, and a byte of the value here:
				// the digest reads CRLF as LF, so a string that held one
				// would be two values under one digest
				if sql[j] == carriageReturn {
					return no(j, "holds a carriage return in a string")
				}
				if ok, why := space(j); !ok && why != "" {
					return no(j, why+" in a string")
				}
				j++
			}
			out = append(out, token{kind: stringToken, text: sql[i : j+1], at: i})
			i = j + 1
		case c == doubleQuote:
			j := i + 1
			for j < len(sql) && sql[j] != doubleQuote {
				// what stands in quotes is a name that could stand bare, were
				// it not a word of SQL: nothing a reader of the file, of the
				// lock or of an error could take for anything else
				if sql[j] == '\\' {
					return no(j, "holds a backslash in a quoted name")
				}
				if !identByte(sql[j]) || (j == i+1 && digit(sql[j])) {
					return no(j, "holds a quoted name with a character that is not a letter of ASCII, a digit or _ (or that begins with a digit): quotes are for a column called by a word of SQL, \"order\", and for nothing else")
				}
				j++
			}
			if j >= len(sql) {
				return no(i, "opens a quoted name that is never closed")
			}
			if j+1 < len(sql) && sql[j+1] == doubleQuote {
				return no(j, `holds "" in or after a quoted name`)
			}
			if j == i+1 || j-i-1 > longestName {
				return no(i, "holds a quoted name that is empty, or longer than 63 characters")
			}
			out = append(out, token{kind: quotedToken, text: sql[i : j+1], at: i})
			i = j + 1
		case c == '(' || c == ')' || c == ',' || c == ';' || c == '.':
			out = append(out, token{kind: punctToken, text: string(c), up: string(c), at: i})
			i++
		case strings.IndexByte(operatorBytes, c) >= 0:
			j := i
			for j < len(sql) && strings.IndexByte(operatorBytes, sql[j]) >= 0 {
				// a comment begins wherever two hyphens meet, to both databases
				if sql[j] == '-' && j+1 < len(sql) && sql[j+1] == '-' {
					break
				}
				j++
			}
			op := sql[i:j]
			if strings.Contains(sql[i:min(j+1, len(sql))], "/*") {
				return no(i, "holds /*: a package's file has no block comment, which postgres nests and sqlite does not")
			}
			if !operators[op] {
				return no(i, "holds "+op+", which is not one operator of = < > <= >= <> != + - * / || - write a space between two operators")
			}
			out = append(out, token{kind: punctToken, text: op, up: op, at: i})
			i = j
		case c == '\\':
			return no(i, "holds a backslash outside a string")
		default:
			return no(i, "holds "+string(c)+", which is no token of a package's file")
		}
	}
	return out, nil
}

// serialise writes tokens as text: each as it was written, a space between
// two. What is sent to the database is this, never the file's own text
func serialise(tokens []token) string {
	var b strings.Builder
	for i, t := range tokens {
		if i > 0 {
			b.WriteByte(' ')
		}
		b.WriteString(t.text)
	}
	return b.String()
}

// The words no bare name of a column may be: the ones that begin or join a
// statement or a query, the ones the grammar itself reads, and the ones that
// are a value of the database's rather than a column (current_user). A
// column that must be called one of these is written in quotes.
var sqlWords = map[string]bool{}

func init() {
	for _, w := range strings.Fields(`
		ABORT ADD ALL ALTER ALWAYS ANALYSE ANALYZE AND ANY ARRAY AS ASC ASYMMETRIC ATTACH AUTHORIZATION AUTOINCREMENT
		BEGIN BETWEEN BINARY BOTH BY CALL CASCADE CASE CAST CHECK COLLATE COLLATION COLUMN COMMIT CONCURRENTLY CONFLICT CONSTRAINT COPY CREATE CROSS
		CURRENT_CATALOG CURRENT_DATE CURRENT_ROLE CURRENT_SCHEMA CURRENT_TIME CURRENT_TIMESTAMP CURRENT_USER
		DATABASE DEFAULT DEFERRABLE DEFERRED DELETE DESC DETACH DISTINCT DO DROP EACH ELSE END ESCAPE EXCEPT EXCLUDE EXCLUSIVE EXECUTE EXISTS EXPLAIN
		FALSE FETCH FILTER FOR FOREIGN FREEZE FROM FULL FUNCTION GENERATED GLOB GRANT GROUP HAVING IDENTITY IF ILIKE IMMEDIATE IN INDEX INDEXED INHERIT INHERITS INITIALLY INNER INSERT INSTEAD INTERSECT INTO IS ISNULL
		JOIN LATERAL LEADING LEFT LIKE LIMIT LOCALTIME LOCALTIMESTAMP LOCK MATCH MATERIALIZED NATURAL NOT NOTHING NOTNULL NULL NULLS OF OFFSET ON ONLY OR ORDER OUTER OVER OVERLAPS OWNER
		PARTITION PLACING PLAN PRAGMA PRIMARY PROCEDURE QUERY RAISE RECURSIVE REFERENCES REGEXP REINDEX RELEASE RENAME REPLACE RESTRICT RETURNING REVOKE RIGHT ROLLBACK ROW ROWS RULE
		SAVEPOINT SCHEMA SELECT SESSION_USER SET SIMILAR SOME SYMMETRIC SYSTEM_USER TABLE TABLESAMPLE TABLESPACE TEMP TEMPORARY THEN TO TRAILING TRANSACTION TRIGGER TRUE TRUNCATE
		UNION UNIQUE UPDATE USER USING VACUUM VALUES VARIADIC VERBOSE VIEW VIRTUAL WHEN WHERE WINDOW WITH WITHOUT`) {
		sqlWords[w] = true
	}
}

// the types of a column, each one word; the ones of more words and the ones
// with a length are read by columnType
var plainTypes = map[string]bool{}

// The functions an expression may call: each computes from its arguments
// alone, and is a function of the database it is listed for itself - on
// postgres of pg_catalog, on sqlite built in - so the name is not one the
// app or an extension could have given to something else.
var callsOfBoth, callsOfPostgres, callsOfSQLite = map[string]bool{}, map[string]bool{}, map[string]bool{}

func init() {
	for _, w := range strings.Fields("INTEGER INT BIGINT SMALLINT TEXT BOOLEAN BOOL REAL FLOAT DATE TIME TIMESTAMPTZ DATETIME BLOB BYTEA JSON JSONB UUID SERIAL BIGSERIAL") {
		plainTypes[w] = true
	}
	for _, w := range strings.Fields("LOWER UPPER LENGTH TRIM LTRIM RTRIM SUBSTR COALESCE NULLIF ABS ROUND") {
		callsOfBoth[w] = true
	}
	for _, w := range strings.Fields("NOW GEN_RANDOM_UUID") {
		callsOfPostgres[w] = true
	}
	for _, w := range strings.Fields("IFNULL DATETIME DATE TIME STRFTIME JULIANDAY UNIXEPOCH INSTR") {
		callsOfSQLite[w] = true
	}
}

// created is the tables and indexes the files of one package have created,
// read in their order, and still has: the files are the package's whole
// history, so what they did not create was there before them and is not the
// package's, whatever its name. The prefix alone made the app's audit_log a
// table of the package audit, to drop, rename or alter (the fifth review,
// P-2), and the tables a package that was taken out left behind the tables
// of the next one whose name begins theirs.
type created struct {
	tables map[string]bool
	// the table of each index: an index goes with its table, renamed or dropped
	indexes map[string]string
}

func newCreated() *created {
	return &created{tables: map[string]bool{}, indexes: map[string]string{}}
}

// parser reads the tokens of one file
type parser struct {
	t []token
	i int
	// the package's prefix in lower case, "kit_"; "" takes any name (Tables)
	prefix  string
	dialect Dialect
	// the functions of either database may be called (Tables, which a build
	// runs before it knows the database)
	either bool
	bad    *refusal
	depth  int
	// the tables the file creates, or renames one to, in lower case, in order
	tables []string
	// what the package's files have created so far, this one included
	names *created
	// the table a create table is reading, which its own keys may reference
	creating string
	// where the file ends, for a refusal at its end
	end int
}

func (p *parser) at() int {
	if p.i < len(p.t) {
		return p.t[p.i].at
	}
	return p.end
}

func (p *parser) fail(why string) bool {
	if p.bad == nil {
		p.bad = &refusal{at: p.at(), why: why}
	}
	return false
}

func (p *parser) here() string {
	if p.i >= len(p.t) {
		return "the end of the file"
	}
	// a string of the file may hold a line end and a tab: what is said of
	// it is one line, whatever the file wrote
	text := strings.Join(strings.Fields(p.t[p.i].text), " ")
	if len(text) > 40 {
		text = text[:40] + "..."
	}
	return text
}

// word is whether the token at i is the bare word w (or the punctuation w)
func (p *parser) word(w string) bool {
	return p.i < len(p.t) && (p.t[p.i].kind == identToken || p.t[p.i].kind == punctToken) && p.t[p.i].up == w
}

func (p *parser) wordAt(i int, w string) bool {
	return i < len(p.t) && (p.t[i].kind == identToken || p.t[i].kind == punctToken) && p.t[i].up == w
}

// take steps over the word w if it is next
func (p *parser) take(w string) bool {
	if p.word(w) {
		p.i++
		return true
	}
	return false
}

// takes steps over the words given, all or none
func (p *parser) takes(words ...string) bool {
	for k, w := range words {
		if !p.wordAt(p.i+k, w) {
			return false
		}
	}
	p.i += len(words)
	return true
}

func (p *parser) need(w string) bool {
	if p.take(w) {
		return true
	}
	return p.fail("has " + p.here() + " where " + strings.ToLower(w) + " is expected")
}

// own reads one name of the package's - a table, an index, a constraint:
// bare, and carrying the prefix after the databases' folding (both compare a
// bare name without its case). Never in quotes: a name with the prefix is no
// word of SQL and needs none, and postgres keeps the case of a quoted name,
// so "kit_T" and kit_t would be two tables. Never with a schema before it:
// no form takes a point.
func (p *parser) own(what string) (string, bool) {
	if p.i >= len(p.t) {
		return "", p.fail("names no " + what)
	}
	tok := p.t[p.i]
	var name string
	switch tok.kind {
	case identToken:
		name = strings.ToLower(tok.text)
		if sqlWords[tok.up] {
			return "", p.fail("has " + tok.text + " where the name of " + what + " is expected")
		}
	case quotedToken:
		if p.bad == nil {
			p.bad = &refusal{at: tok.at, notOwn: true, why: "names " + tok.text + " in quotes: " + what + " of a package is written bare, as " + p.prefix + "..., and quotes are for a column called by a word of SQL"}
		}
		return "", false
	default:
		return "", p.fail("has " + p.here() + " where the name of " + what + " is expected")
	}
	if p.prefix != "" && (!strings.HasPrefix(name, p.prefix) || len(name) == len(p.prefix)) {
		// the whole of a name with a schema, for the one who reads the error
		if p.wordAt(p.i+1, ".") && p.i+2 < len(p.t) && (p.t[p.i+2].kind == identToken || p.t[p.i+2].kind == quotedToken) {
			name += "." + p.t[p.i+2].text
		}
		if p.bad == nil {
			p.bad = &refusal{at: tok.at, notOwn: true, why: "touches " + name + ", which is not a name of the package's: " + what + " of a package is named " + p.prefix + "... and has no schema before it"}
		}
		return "", false
	}
	p.i++
	return name, true
}

// ownTable reads the name of a table the package's files created, and still
// have: the one a statement alters, indexes, references or drops
func (p *parser) ownTable(what string) (string, bool) {
	at := p.at()
	name, ok := p.own(what)
	if !ok {
		return "", false
	}
	if !p.names.tables[name] && name != p.creating {
		if p.bad == nil {
			p.bad = &refusal{at: at, notOwn: true, why: "touches " + name + ", a table no file of the package has created before this statement, or one it has dropped or renamed since: a package's files alter, index, reference and drop the tables they created themselves, and a table that was there before them is not the package's, whatever its name"}
		}
		return "", false
	}
	return name, true
}

// creates reads [IF NOT EXISTS] name after CREATE TABLE or CREATE INDEX, and
// refuses the three words: a table or an index that is there already was made
// by somebody else, and a file that went on past it would call the app's
// table its own. The name is read first, so that one that is not the
// package's is refused as that
func (p *parser) creates(what string) (string, bool) {
	at := p.at()
	had := p.takes("IF", "NOT", "EXISTS")
	name, ok := p.own(what)
	if !ok {
		return "", false
	}
	if had {
		if p.bad == nil {
			p.bad = &refusal{at: at, why: "has if not exists on " + name + ": a package's file creates " + what + " that is not there, and one that is there already is not the package's - when the create fails, the name is taken"}
		}
		return "", false
	}
	return name, true
}

// column reads the name of a column: quoted, or a bare name that is no word
// of SQL
func (p *parser) column() bool {
	if p.i >= len(p.t) {
		return p.fail("names no column")
	}
	tok := p.t[p.i]
	switch tok.kind {
	case quotedToken:
	case identToken:
		if sqlWords[tok.up] {
			return p.fail("has " + tok.text + " where the name of a column is expected: a column called by a word of SQL is written in quotes")
		}
	default:
		return p.fail("has " + p.here() + " where the name of a column is expected")
	}
	p.i++
	return true
}

// columns reads ( a, b )
func (p *parser) columns() bool {
	if !p.need("(") {
		return false
	}
	for {
		if !p.column() {
			return false
		}
		if !p.take(",") {
			return p.need(")")
		}
	}
}

func (p *parser) number() bool {
	if p.i < len(p.t) && p.t[p.i].kind == numberToken {
		p.i++
		return true
	}
	return false
}

func (p *parser) str() bool {
	if p.i < len(p.t) && p.t[p.i].kind == stringToken {
		p.i++
		return true
	}
	return false
}

func (p *parser) wholeNumber() bool {
	if p.i < len(p.t) && p.t[p.i].kind == numberToken && !strings.Contains(p.t[p.i].text, ".") {
		p.i++
		return true
	}
	return p.fail("has " + p.here() + " where a whole number is expected")
}

// columnType reads the type of a column, from a fixed list
func (p *parser) columnType() bool {
	if p.i >= len(p.t) || p.t[p.i].kind != identToken {
		return p.fail("has " + p.here() + " where the type of a column is expected")
	}
	w := p.t[p.i].up
	switch {
	case plainTypes[w]:
		p.i++
		return true
	case w == "DOUBLE":
		p.i++
		return p.need("PRECISION")
	case w == "VARCHAR" || w == "CHAR":
		p.i++
		if p.take("(") {
			return p.wholeNumber() && p.need(")")
		}
		return true
	case w == "NUMERIC" || w == "DECIMAL":
		p.i++
		if p.take("(") {
			if !p.wholeNumber() {
				return false
			}
			if p.take(",") && !p.wholeNumber() {
				return false
			}
			return p.need(")")
		}
		return true
	case w == "TIMESTAMP":
		p.i++
		if p.take("WITH") || p.take("WITHOUT") {
			return p.need("TIME") && p.need("ZONE")
		}
		return true
	}
	return p.fail("has " + p.t[p.i].text + " where the type of a column is expected: the types are integer, int, bigint, smallint, serial, bigserial, text, varchar(n), char(n), boolean, bool, real, float, double precision, numeric(p, s), decimal(p, s), date, time, timestamp [with|without time zone], timestamptz, datetime, blob, bytea, json, jsonb, uuid")
}

func (p *parser) callable(name string) bool {
	if callsOfBoth[name] {
		return true
	}
	if p.either {
		return callsOfPostgres[name] || callsOfSQLite[name]
	}
	if p.dialect == Postgres {
		return callsOfPostgres[name]
	}
	return callsOfSQLite[name]
}

// The expressions. columns says whether a name of a column may stand in
// one: in a check, in an index and in the where of an index it may, in a
// default it may not. No expression holds a query, a name with a point, a
// cast, a case or a call outside the list.
//
//	expr    = and { OR and }
//	and     = not { AND not }
//	not     = NOT not | compare
//	compare = sum [ (= < > <= >= <> !=) sum | IS [NOT] NULL | [NOT] IN ( literal {, literal} )
//	              | [NOT] LIKE sum | [NOT] BETWEEN sum AND sum ]
//	sum     = term { (+ - ||) term }
//	term    = unary { (* /) unary }
//	unary   = (+ -) unary | primary
//	primary = number | string | TRUE | FALSE | NULL | CURRENT_TIMESTAMP | CURRENT_DATE | CURRENT_TIME
//	        | ( expr ) | call ( [expr {, expr}] ) | column
func (p *parser) expr(columns bool) bool {
	if p.depth++; p.depth > 40 {
		return p.fail("nests expressions more than 40 deep")
	}
	defer func() { p.depth-- }()
	if !p.and(columns) {
		return false
	}
	for p.take("OR") {
		if !p.and(columns) {
			return false
		}
	}
	return true
}

func (p *parser) and(columns bool) bool {
	if !p.not(columns) {
		return false
	}
	for p.take("AND") {
		if !p.not(columns) {
			return false
		}
	}
	return true
}

func (p *parser) not(columns bool) bool {
	if p.word("NOT") {
		if p.depth++; p.depth > 40 {
			return p.fail("nests expressions more than 40 deep")
		}
		defer func() { p.depth-- }()
		p.i++
		return p.not(columns)
	}
	return p.compare(columns)
}

func (p *parser) compare(columns bool) bool {
	if !p.sum(columns) {
		return false
	}
	for _, op := range []string{"=", "<", ">", "<=", ">=", "<>", "!="} {
		if p.take(op) {
			return p.sum(columns)
		}
	}
	if p.take("IS") {
		p.take("NOT")
		return p.need("NULL")
	}
	negated := p.wordAt(p.i+1, "IN") || p.wordAt(p.i+1, "LIKE") || p.wordAt(p.i+1, "BETWEEN")
	if p.word("NOT") && negated {
		p.i++
	}
	switch {
	case p.take("IN"):
		// a list of literals in parentheses, and nothing else: sqlite reads
		// a bare name after IN as a table
		if !p.need("(") {
			return false
		}
		for {
			if !p.literal() {
				return false
			}
			if !p.take(",") {
				return p.need(")")
			}
		}
	case p.take("LIKE"):
		return p.sum(columns)
	case p.take("BETWEEN"):
		return p.sum(columns) && p.need("AND") && p.sum(columns)
	}
	return true
}

// literal is a number with or without a sign, a string, or null
func (p *parser) literal() bool {
	if p.take("NULL") || p.str() {
		return true
	}
	if !p.take("-") {
		p.take("+")
	}
	if p.number() {
		return true
	}
	return p.fail("has " + p.here() + " where a number or a string is expected")
}

func (p *parser) sum(columns bool) bool {
	if !p.term(columns) {
		return false
	}
	for p.take("+") || p.take("-") || p.take("||") {
		if !p.term(columns) {
			return false
		}
	}
	return true
}

func (p *parser) term(columns bool) bool {
	if !p.unary(columns) {
		return false
	}
	for p.take("*") || p.take("/") {
		if !p.unary(columns) {
			return false
		}
	}
	return true
}

func (p *parser) unary(columns bool) bool {
	signs := 0
	for p.take("+") || p.take("-") {
		if signs++; signs > 4 {
			return p.fail("has more than four signs in a row")
		}
	}
	return p.primary(columns)
}

func (p *parser) primary(columns bool) bool {
	if p.number() || p.str() {
		return true
	}
	if p.i >= len(p.t) {
		return p.fail("ends where a value is expected")
	}
	tok := p.t[p.i]
	if tok.kind == punctToken && tok.text == "(" {
		p.i++
		return p.expr(columns) && p.need(")")
	}
	if tok.kind == identToken {
		switch tok.up {
		case "TRUE", "FALSE", "NULL", "CURRENT_TIMESTAMP", "CURRENT_DATE", "CURRENT_TIME":
			p.i++
			return true
		}
		if p.wordAt(p.i+1, "(") {
			return p.call(columns)
		}
	}
	if columns && (tok.kind == identToken || tok.kind == quotedToken) {
		return p.column()
	}
	return p.fail("has " + p.here() + " where a value is expected")
}

// call reads name ( arguments ), for a name of the list
func (p *parser) call(columns bool) bool {
	tok := p.t[p.i]
	if !p.callable(tok.up) {
		return p.fail("calls " + tok.text + ", which is not a function a package's file may call on this database: lower, upper, length, trim, ltrim, rtrim, substr, coalesce, nullif, abs, round; on postgres also now and gen_random_uuid; on sqlite also ifnull, datetime, date, time, strftime, julianday, unixepoch and instr")
	}
	p.i += 2
	if p.take(")") {
		return true
	}
	for {
		if !p.expr(columns) {
			return false
		}
		if !p.take(",") {
			return p.need(")")
		}
	}
}

// value is what a default is: a literal, one of the database's own
// constants, a call of the list with values as arguments, or an expression
// of those in parentheses
func (p *parser) value() bool {
	if p.i < len(p.t) && p.t[p.i].kind == identToken {
		switch p.t[p.i].up {
		case "TRUE", "FALSE", "NULL", "CURRENT_TIMESTAMP", "CURRENT_DATE", "CURRENT_TIME":
			p.i++
			return true
		}
		if p.wordAt(p.i+1, "(") {
			return p.call(false)
		}
	}
	if p.take("(") {
		return p.expr(false) && p.need(")")
	}
	if p.str() {
		return true
	}
	if !p.take("-") {
		p.take("+")
	}
	if p.number() {
		return true
	}
	return p.fail("has " + p.here() + " where a default is expected: a number, a string, true, false, null, current_timestamp, a call of the list, or an expression of those in parentheses")
}

// actions reads the actions of a foreign key: ON DELETE x, ON UPDATE x
func (p *parser) actions() bool {
	for n := 0; p.word("ON"); n++ {
		if n == 2 {
			return p.fail("has a third action on a foreign key")
		}
		p.i++
		if !p.take("DELETE") && !p.take("UPDATE") {
			return p.fail("has " + p.here() + " where delete or update is expected")
		}
		switch {
		case p.take("CASCADE"), p.take("RESTRICT"), p.takes("SET", "NULL"), p.takes("SET", "DEFAULT"), p.takes("NO", "ACTION"):
		default:
			return p.fail("has " + p.here() + " where cascade, restrict, set null, set default or no action is expected")
		}
	}
	return true
}

// references reads REFERENCES own [( columns )] [actions]. The table is the
// package's own: a key to a table of the app's can stop the app's deletes,
// and on sqlite one to a column that is not unique stops every write of
// that table, so a package's file has none
func (p *parser) references() bool {
	if !p.need("REFERENCES") {
		return false
	}
	if _, ok := p.ownTable("the table a foreign key references"); !ok {
		return false
	}
	if p.word("(") && !p.columns() {
		return false
	}
	return p.actions()
}

// constraintName reads CONSTRAINT own, if it is there. The name is the
// package's: on postgres the name of a key is the name of its index, a
// relation of the schema like a table
func (p *parser) constraintName() bool {
	if !p.take("CONSTRAINT") {
		return true
	}
	_, ok := p.own("a constraint")
	return ok
}

// tableConstraint reads a constraint of the whole table
func (p *parser) tableConstraint() bool {
	if !p.constraintName() {
		return false
	}
	switch {
	case p.takes("PRIMARY", "KEY"), p.take("UNIQUE"):
		return p.columns()
	case p.take("CHECK"):
		return p.need("(") && p.expr(true) && p.need(")")
	case p.takes("FOREIGN", "KEY"):
		return p.columns() && p.references()
	}
	return p.fail("has " + p.here() + " where primary key, unique, check or foreign key is expected")
}

// columnDefinition reads name type { constraint }
func (p *parser) columnDefinition() bool {
	if !p.column() || !p.columnType() {
		return false
	}
	for n := 0; ; n++ {
		if n > 16 {
			return p.fail("has more than sixteen constraints on a column")
		}
		named := p.word("CONSTRAINT")
		if !p.constraintName() {
			return false
		}
		switch {
		case p.takes("PRIMARY", "KEY"):
			if !p.take("ASC") {
				p.take("DESC")
			}
			p.take("AUTOINCREMENT")
		case p.takes("NOT", "NULL"), p.take("NULL"), p.take("UNIQUE"):
		case p.take("DEFAULT"):
			if !p.value() {
				return false
			}
		case p.take("CHECK"):
			if !(p.need("(") && p.expr(true) && p.need(")")) {
				return false
			}
		case p.word("REFERENCES"):
			if !p.references() {
				return false
			}
		case p.take("GENERATED"):
			// an identity column, with no options: (sequence name x) would name a relation
			if !p.take("ALWAYS") && !p.takes("BY", "DEFAULT") {
				return p.fail("has " + p.here() + " where always or by default is expected")
			}
			if !(p.need("AS") && p.need("IDENTITY")) {
				return false
			}
		default:
			if named {
				return p.fail("has " + p.here() + " where a constraint is expected after its name")
			}
			return true
		}
	}
}

func (p *parser) ifExists() {
	p.takes("IF", "EXISTS")
}

// where reads [WHERE expr]
func (p *parser) where() bool {
	if !p.take("WHERE") {
		return true
	}
	return p.expr(true)
}

// statement reads one statement of the list, up to and not over its semicolon
func (p *parser) statement() bool {
	switch {
	case p.takes("CREATE", "TABLE"):
		name, ok := p.creates("a table")
		if !ok || !p.need("(") {
			return false
		}
		p.creating = name
		defer func() { p.creating = "" }()
		for {
			constraint := p.word("CONSTRAINT") || p.word("PRIMARY") || p.word("UNIQUE") || p.word("CHECK") || p.word("FOREIGN")
			if constraint && !p.tableConstraint() || !constraint && !p.columnDefinition() {
				return false
			}
			if !p.take(",") {
				break
			}
		}
		if !p.need(")") {
			return false
		}
		p.tables = append(p.tables, name)
		p.names.tables[name] = true
		return true
	case p.takes("CREATE", "INDEX"), p.takes("CREATE", "UNIQUE", "INDEX"):
		index, ok := p.creates("an index")
		if !ok || !p.need("ON") {
			return false
		}
		table, ok := p.ownTable("a table")
		if !ok || !p.need("(") {
			return false
		}
		for {
			if !p.expr(true) {
				return false
			}
			if !p.take("ASC") {
				p.take("DESC")
			}
			if !p.take(",") {
				break
			}
		}
		if !p.need(")") || !p.where() {
			return false
		}
		p.names.indexes[index] = table
		return true
	case p.takes("ALTER", "TABLE"):
		table, ok := p.ownTable("a table")
		if !ok {
			return false
		}
		switch {
		case p.take("ADD"):
			if p.word("CONSTRAINT") {
				return p.tableConstraint()
			}
			p.take("COLUMN")
			return p.columnDefinition()
		case p.takes("RENAME", "COLUMN"):
			return p.column() && p.need("TO") && p.column()
		case p.takes("RENAME", "TO"):
			to, ok := p.own("a table")
			if !ok {
				return false
			}
			// the table is the package's under its new name, its indexes with it
			delete(p.names.tables, table)
			p.names.tables[to] = true
			for index, of := range p.names.indexes {
				if of == table {
					p.names.indexes[index] = to
				}
			}
			p.tables = append(p.tables, to)
			return true
		case p.takes("DROP", "COLUMN"):
			return p.column()
		case p.takes("DROP", "CONSTRAINT"):
			_, ok := p.own("a constraint")
			return ok
		case p.takes("ALTER", "COLUMN"):
			if !p.column() {
				return false
			}
			switch {
			case p.takes("SET", "DEFAULT"):
				return p.value()
			case p.takes("DROP", "DEFAULT"), p.takes("SET", "NOT", "NULL"), p.takes("DROP", "NOT", "NULL"):
				return true
			}
			return p.fail("has " + p.here() + " where set default, drop default, set not null or drop not null is expected")
		}
		return p.fail("has " + p.here() + " where add, rename column, rename to, drop column, drop constraint or alter column is expected")
	case p.takes("DROP", "TABLE"):
		p.ifExists()
		table, ok := p.ownTable("a table")
		if !ok {
			return false
		}
		delete(p.names.tables, table)
		for index, of := range p.names.indexes {
			if of == table {
				delete(p.names.indexes, index)
			}
		}
		return true
	case p.takes("DROP", "INDEX"):
		p.ifExists()
		at := p.at()
		index, ok := p.own("an index")
		if !ok {
			return false
		}
		if _, made := p.names.indexes[index]; !made {
			if p.bad == nil {
				p.bad = &refusal{at: at, notOwn: true, why: "touches " + index + ", an index no file of the package has created before this statement, or one that went with its table since: a package's files drop the indexes they created themselves"}
			}
			return false
		}
		delete(p.names.indexes, index)
		return true
	}
	for _, w := range []string{"INSERT", "UPDATE", "DELETE", "SELECT", "REPLACE", "WITH", "VALUES", "TRUNCATE", "COPY", "MERGE"} {
		if p.word(w) {
			return p.fail("begins a statement with " + p.here() + ": a package's file defines the package's tables and reads or writes no row - rows are read and written by the package's Go code, with the app's database handle")
		}
	}
	begins := p.here()
	if p.i+1 < len(p.t) && p.t[p.i].kind == identToken && p.t[p.i+1].kind == identToken {
		begins += " " + p.t[p.i+1].text
	}
	return p.fail("begins a statement with " + begins + ", which is none of create table, create [unique] index, alter table, drop table and drop index")
}

// parsePackage reads a package's file whole: its statements, each the
// tokens of one accepted form written out with a space between two and
// without its semicolon, and the tables it creates - or the first place
// where the file is not of the grammar. prefix "" reads a file for any
// package; either takes the functions of both databases. names is what the
// package's earlier files created, and is left as this file leaves it: the
// files of a package are read in their order, with one of it between them.
func parsePackage(body, prefix string, dialect Dialect, either bool, names *created) ([]statement, []string, *refusal) {
	// a package's file always runs in the runner's transaction: the line
	// that takes the app's own file out of it is not a comment like another
	if strings.EqualFold(strings.TrimSpace(firstLine(body)), Outside) {
		return nil, nil, &refusal{why: "begins with the line " + Outside + ": a package's file always runs inside the runner's transaction"}
	}
	tokens, bad := tokenize(body)
	if bad != nil {
		return nil, nil, bad
	}
	p := &parser{t: tokens, prefix: strings.ToLower(prefix), dialect: dialect, either: either, end: len(body), names: names}
	var out []statement
	for p.i < len(p.t) {
		start := p.i
		if !p.statement() {
			return nil, nil, p.bad
		}
		if !p.word(";") {
			p.fail("has " + p.here() + " where the statement ends: every statement of a package's file ends with a semicolon, and nothing stands between the end of its form and that semicolon")
			return nil, nil, p.bad
		}
		st := statement{text: serialise(p.t[start:p.i]), from: p.t[start].at}
		for _, tok := range p.t[start:p.i] {
			word := tok.up
			if tok.kind != identToken && tok.kind != punctToken {
				word = "Q"
			}
			// one statement is sent at a time, and what is sent holds no
			// semicolon: a string and a quoted name are the only tokens
			// that could carry one, and to both databases they are one token
			if tok.kind == punctToken && tok.text == ";" {
				panic("migrate: a semicolon inside a parsed statement")
			}
			st.words = append(st.words, word)
		}
		out = append(out, st)
		p.i++
	}
	return out, p.tables, nil
}

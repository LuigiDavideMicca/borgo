package migrate

import (
	"strings"
)

// Class is what a statement of a migration does that a person wants to know
// before it runs. Provisional in 2.0.
type Class string

const (
	// data that is there is gone afterwards, or overwritten in every row
	Destructive Class = "destructive"
	// the engine documents a lock that stops writes, or reads, for as long
	// as the table is big
	Blocking Class = "blocking"
	// code written for the schema before this file may fail on the schema
	// after it: the release still running during a deploy
	Incompatible Class = "incompatible"
	// the reader could not tell. Never read as safe
	Unknown Class = "unknown"
)

// Finding is one thing Classify read in one statement.
type Finding struct {
	Class Class `json:"class"`
	// a short, stable name of the rule: drop-table, add-not-null
	Rule string `json:"rule"`
	// the line of the file the statement begins on, from 1
	Line int `json:"line"`
	// the statement, shortened to one line
	Statement string `json:"statement"`
	// what the engine does, and where its documentation says so
	Why string `json:"why"`
	// the reason the file gives for it, when the file acknowledges its class
	Acknowledged string `json:"acknowledged,omitempty"`
}

// Review is what Classify read in one file.
type Review struct {
	Findings []Finding `json:"findings"`
	// the classes the file acknowledges, each with its reason
	Acknowledged map[Class]string `json:"acknowledged"`
}

// Has says whether the review holds a finding of class that the file does
// not acknowledge.
func (r Review) Has(class Class) bool {
	for _, f := range r.Findings {
		if f.Class == class && f.Acknowledged == "" {
			return true
		}
	}
	return false
}

// Classify reads the statements of one of the app's own migrations and says
// which lose data, which lock a large table and which the code still running
// may not live with - and which it could not tell. It is a report: nothing
// here stops a file from running (see Migrator.Gate for that).
//
// It reads one file, not the schema: it does not know how large a table is,
// nor what a function does. A statement it has no rule for is Unknown, by a
// closed list of the statements it knows to be additive.
//
// A class is acknowledged by a line among the comments that open the file:
//
//	-- borgo: destructive, nothing reads this table since 0041
//
// which leaves the finding in the review, with the reason.
func Classify(body []byte, dialect Dialect) Review {
	text := strings.TrimPrefix(string(body), bom)
	review := Review{Acknowledged: acknowledged(text)}
	nested := dialect == Postgres
	statements := split(text, nested)
	tokens := make([][]string, len(statements))
	// a table dropped and another renamed to its name later in the file is
	// the rebuild sqlite documents, not a table lost
	// - and only where the rows were copied across first: INSERT INTO the
	// table that takes the name, SELECT .. FROM the one dropped
	type rename struct {
		at   int
		from string
	}
	renamed := map[string]rename{}
	copies := map[string]int{}
	for i, s := range statements {
		tokens[i] = cut(s.words)
		if from, to := renameOf(tokens[i]); to != "" {
			renamed[to] = rename{i, from}
		}
		if into, from := wholeCopy(tokens[i]); into != "" {
			if _, seen := copies[into+"\x00"+from]; !seen {
				copies[into+"\x00"+from] = i
			}
		}
	}
	dropped := map[string]bool{}
	line, at := 1, 0
	for i, s := range statements {
		// where its first word is: past the comments above it
		begin := skipBlank(text, s.from, nested)
		line += strings.Count(text[at:begin], "\n")
		at = begin
		tok := tokens[i]
		found := classifyStatement(tok, dialect)
		if name := dropTarget(tok); name != "" && name != "Q" {
			later, ok := renamed[name]
			first, copied := copies[later.from+"\x00"+name]
			if ok && later.at > i && copied && first < i && later.from != "Q" {
				dropped[name] = true
				found = []finding{{Unknown, "rebuild", "a table's rows are copied to another, the table is dropped and the other renamed to its name: what the new table keeps of the old one is not compared (sqlite.org/lang_altertable.html, making other kinds of table schema changes)"}}
			}
		}
		if _, to := renameOf(tok); to != "" && dropped[to] {
			found = nil
		}
		if len(found) == 0 {
			continue
		}
		shown := shorten(statementText(text, begin, s))
		for _, f := range found {
			review.Findings = append(review.Findings, Finding{Class: f.class, Rule: f.rule, Line: line, Statement: shown, Why: f.why, Acknowledged: review.Acknowledged[f.class]})
		}
	}
	if nul := strings.IndexByte(text, 0); nul >= 0 {
		review.Findings = append(review.Findings, Finding{Class: Unknown, Rule: "nul", Line: 1 + strings.Count(text[:nul], "\n"), Statement: "", Why: "the file holds a NUL byte: sqlite reads a statement only up to it, and what follows was not read", Acknowledged: review.Acknowledged[Unknown]})
	}
	return review
}

// statementText is the statement from its first word, without the comments
// that stand above it
func statementText(text string, begin int, s statement) string {
	end := s.from + strings.Index(text[s.from:], s.text) + len(s.text)
	if end < begin || end > len(text) {
		return s.text
	}
	return text[begin:end]
}

// skipBlank is the first byte at or after i that is neither space nor comment
func skipBlank(sql string, i int, nested bool) int {
	for i < len(sql) {
		c := sql[i]
		switch {
		case c == ' ' || c == '\t' || c == lineFeed || c == carriageReturn || c == ';':
			i++
		case c == '-' && i+1 < len(sql) && sql[i+1] == '-':
			for i < len(sql) && sql[i] != lineFeed && !(nested && sql[i] == carriageReturn) {
				i++
			}
		case c == '/' && i+1 < len(sql) && sql[i+1] == '*':
			i = commentEnd(sql, i, nested) + 1
		default:
			return i
		}
	}
	return len(sql)
}

// acknowledged reads the comment lines that open a file for the classes the
// developer acknowledges: -- borgo: <class>, <reason>. Only lines that begin
// with -- before the first line that does not: one in a block comment, in a
// string or after a statement is text
func acknowledged(text string) map[Class]string {
	out := map[Class]string{}
	for len(text) > 0 {
		var line string
		line, text, _ = strings.Cut(text, "\n")
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if !strings.HasPrefix(line, "--") {
			break
		}
		rest := strings.TrimSpace(strings.TrimLeft(line, "-"))
		if len(rest) < 6 || !strings.EqualFold(rest[:6], "borgo:") {
			continue
		}
		class, reason, _ := strings.Cut(rest[6:], ",")
		reason = strings.TrimSpace(reason)
		if reason == "" {
			continue
		}
		switch c := Class(strings.ToLower(strings.TrimSpace(class))); c {
		case Destructive, Blocking, Incompatible, Unknown:
			out[c] = reason
		}
	}
	return out
}

// cut is the words of a statement cut further at ( ) and , which the
// splitter leaves inside its words: "0,DROP" is three
func cut(words []string) []string {
	out := make([]string, 0, len(words))
	for _, w := range words {
		start := 0
		for i := 0; i < len(w); i++ {
			if c := w[i]; c == '(' || c == ')' || c == ',' {
				if i > start {
					out = append(out, w[start:i])
				}
				out = append(out, w[i:i+1])
				start = i + 1
			}
		}
		if start < len(w) {
			out = append(out, w[start:])
		}
	}
	return out
}

type finding struct {
	class Class
	rule  string
	why   string
}

func at(tok []string, i int) string {
	if i < 0 || i >= len(tok) {
		return ""
	}
	return tok[i]
}

// has says whether a follows b somewhere in tok: NOT VALID, USING INDEX
func has(tok []string, a, b string) bool {
	for i := 0; i+1 < len(tok); i++ {
		if tok[i] == a && tok[i+1] == b {
			return true
		}
	}
	return false
}

func contains(tok []string, w string) bool {
	for _, t := range tok {
		if t == w {
			return true
		}
	}
	return false
}

// tableName steps over a table's name at i - schema.name, "schema"."name" -
// and returns it with what follows
func tableName(tok []string, i int) (string, int) {
	if at(tok, i) == "IF" {
		// IF EXISTS, IF NOT EXISTS
		for i < len(tok) && (tok[i] == "IF" || tok[i] == "NOT" || tok[i] == "EXISTS") {
			i++
		}
	}
	if at(tok, i) == "ONLY" {
		i++
	}
	if i >= len(tok) {
		return "", i
	}
	name := tok[i]
	i++
	for at(tok, i) == "." && i+1 < len(tok) {
		name = tok[i+1]
		i += 2
	}
	if at(tok, i) == "*" {
		i++
	}
	if dot := strings.LastIndexByte(name, '.'); dot >= 0 {
		name = name[dot+1:]
	}
	return name, i
}

// dropTarget is the table a DROP TABLE of one table names, or ""
func dropTarget(tok []string) string {
	if at(tok, 0) != "DROP" || at(tok, 1) != "TABLE" {
		return ""
	}
	name, next := tableName(tok, 2)
	if next != len(tok) {
		return ""
	}
	return name
}

// wholeCopy is y and x of INSERT INTO y [(..)] SELECT .. FROM x [ORDER BY ..]:
// every row of one table, with nothing that could leave one out - no WHERE,
// no LIMIT, no join, no DISTINCT, no grouping, no second query. "" otherwise
func wholeCopy(tok []string) (into, from string) {
	if at(tok, 0) != "INSERT" || at(tok, 1) != "INTO" {
		return "", ""
	}
	into, i := tableName(tok, 2)
	if at(tok, i) == "(" {
		for i < len(tok) && tok[i] != ")" {
			i++
		}
		i++
	}
	if at(tok, i) != "SELECT" || at(tok, i+1) == "DISTINCT" {
		return "", ""
	}
	depth, k := 0, -1
	for j := i + 1; j < len(tok) && k < 0; j++ {
		switch tok[j] {
		case "(":
			depth++
		case ")":
			depth--
		case "FROM":
			if depth == 0 {
				k = j
			}
		}
	}
	if k < 0 {
		return "", ""
	}
	from, n := tableName(tok, k+1)
	if n < len(tok) && tok[n] != "ORDER" {
		return "", ""
	}
	for _, t := range tok[min(n, len(tok)):] {
		switch t {
		case "LIMIT", "OFFSET", "FETCH", "UNION", "EXCEPT", "INTERSECT", "WHERE", "(":
			return "", ""
		}
	}
	if into == "Q" || from == "Q" || into == "" || from == "" {
		return "", ""
	}
	return into, from
}

// renameOf is x and y of ALTER TABLE x RENAME TO y, or ""
func renameOf(tok []string) (string, string) {
	if at(tok, 0) != "ALTER" || at(tok, 1) != "TABLE" {
		return "", ""
	}
	from, i := tableName(tok, 2)
	if at(tok, i) != "RENAME" || at(tok, i+1) != "TO" || i+3 != len(tok) {
		return "", ""
	}
	return from, tok[i+2]
}

const (
	pgAlter   = "postgresql.org/docs/current/sql-altertable.html"
	pgIndex   = "postgresql.org/docs/current/sql-createindex.html"
	liteAlter = "sqlite.org/lang_altertable.html"
)

var (
	whyUnknown       = "the reader has no rule for this statement, and does not call it safe"
	whyOldCode       = "the release still running during a deploy was written for the schema before this statement"
	dropTableLost    = []finding{{Destructive, "drop-table", "the table and its rows are removed (postgresql.org/docs/current/sql-droptable.html, sqlite.org/lang_droptable.html)"}, {Incompatible, "drop-table", whyOldCode + ": it reads and writes this table"}}
	unknownStatement = []finding{{Unknown, "unread", whyUnknown}}
)

func unknown(rule, why string) []finding { return []finding{{Unknown, rule, why}} }

func classifyStatement(tok []string, d Dialect) []finding {
	if len(tok) == 0 {
		return nil
	}
	switch tok[0] {
	case "CREATE":
		return classifyCreate(tok, d)
	case "DROP":
		switch at(tok, 1) {
		case "TABLE":
			if len(tok) < 3 {
				return unknownStatement
			}
			return dropTableLost
		case "INDEX":
			return nil
		case "VIEW":
			return []finding{{Incompatible, "drop-view", whyOldCode + ": it may read this view"}}
		case "SCHEMA", "DATABASE", "MATERIALIZED":
			if d != Postgres {
				return unknownStatement
			}
			return []finding{{Destructive, "drop-" + strings.ToLower(tok[1]), "what it holds is removed"}, {Incompatible, "drop-" + strings.ToLower(tok[1]), whyOldCode}}
		}
		return unknownStatement
	case "TRUNCATE":
		if d != Postgres {
			return unknownStatement
		}
		return []finding{{Destructive, "truncate", "every row of the tables is removed (postgresql.org/docs/current/sql-truncate.html)"}}
	case "DELETE", "UPDATE":
		return unfiltered(tok)
	case "WITH":
		found := unfiltered(tok)
		switch mainVerb(tok) {
		case "INSERT":
			found = append(found, classifyInsert(tok)...)
		case "DELETE", "UPDATE":
		default:
			found = append(found, unknown("select", "a query may call a function, and what a function does is not read")...)
		}
		return found
	case "INSERT":
		return classifyInsert(tok)
	case "COMMENT", "ANALYZE", "ANALYSE":
		return nil
	case "ALTER":
		if at(tok, 1) == "TABLE" {
			return classifyAlterTable(tok, d)
		}
		if contains(tok, "RENAME") {
			return []finding{{Incompatible, "rename", whyOldCode + ": it uses the old name"}}
		}
		return unknownStatement
	case "SELECT":
		return unknown("select", "a query may call a function, and what a function does is not read")
	}
	return unknownStatement
}

func classifyCreate(tok []string, d Dialect) []finding {
	i := 1
	if at(tok, 1) == "OR" && at(tok, 2) == "REPLACE" {
		return unknown("replace", "what is replaced, and what the code still running makes of the new one, is not read")
	}
	for i < len(tok) && (tok[i] == "TEMP" || tok[i] == "TEMPORARY" || tok[i] == "UNLOGGED" || tok[i] == "GLOBAL" || tok[i] == "LOCAL") {
		i++
	}
	switch at(tok, i) {
	case "TABLE", "VIEW", "TYPE", "SEQUENCE", "SCHEMA", "EXTENSION", "DOMAIN":
		if i+1 >= len(tok) {
			return unknownStatement
		}
		return nil
	case "MATERIALIZED":
		if d == Postgres && at(tok, i+1) == "VIEW" {
			return nil
		}
	case "UNIQUE", "INDEX":
		var found []finding
		unique := tok[i] == "UNIQUE"
		if unique {
			if at(tok, i+1) != "INDEX" {
				return unknownStatement
			}
			found = append(found, finding{Incompatible, "unique-index", whyOldCode + ": it may write two rows this index refuses"})
		}
		if d == Postgres && !contains(tok, "CONCURRENTLY") {
			found = append(found, finding{Blocking, "create-index", "a standard index build locks out writes (but not reads) on the table until it is done; CONCURRENTLY, in a file of its own, does not (" + pgIndex + ")"})
		}
		return found
	}
	return unknownStatement
}

func classifyInsert(tok []string) []finding {
	if has(tok, "OR", "REPLACE") {
		return unknown("insert-or-replace", "a row that conflicts is deleted and written again: which rows is not read")
	}
	if has(tok, "DO", "UPDATE") {
		return unknown("upsert", "a row that conflicts is overwritten: which rows is not read")
	}
	return nil
}

// mainVerb is the statement a WITH ends in: the first of these words outside
// every parenthesis
func mainVerb(tok []string) string {
	depth := 0
	for _, t := range tok {
		switch t {
		case "(":
			depth++
		case ")":
			depth--
		case "SELECT", "INSERT", "UPDATE", "DELETE", "MERGE", "VALUES", "TABLE":
			if depth == 0 {
				return t
			}
		}
	}
	return ""
}

// unfiltered finds a DELETE or an UPDATE with no WHERE of its own: the
// statement's, or one inside a WITH. One pass, a frame per parenthesis
func unfiltered(tok []string) []finding {
	type frame struct {
		verb string
		// the WHERE of the verb, and where what it says ends
		where, end int
	}
	var found []finding
	stack := []frame{{where: -1, end: -1}}
	closeFrame := func(f frame, at int) {
		if f.verb == "" {
			return
		}
		end := f.end
		if end < 0 {
			end = at
		}
		if f.where >= 0 && namesColumn(tok[f.where+1:end]) {
			return
		}
		how := "no WHERE"
		if f.where >= 0 {
			how = "a WHERE that names no column, and so filters nothing or everything"
		}
		if f.verb == "DELETE" {
			found = append(found, finding{Destructive, "delete-all", "a DELETE with " + how + " removes every row of the table (sqlite.org/lang_delete.html)"})
		} else {
			found = append(found, finding{Destructive, "update-all", "an UPDATE with " + how + " overwrites the column in every row of the table"})
		}
	}
	for i, t := range tok {
		top := &stack[len(stack)-1]
		switch t {
		case "(":
			stack = append(stack, frame{where: -1, end: -1})
		case ")":
			if len(stack) > 1 {
				closeFrame(*top, i)
				stack = stack[:len(stack)-1]
			}
		case "DELETE":
			if top.verb == "" && (at(tok, i+1) == "FROM" || i == 0) {
				top.verb = t
			}
		case "UPDATE":
			if top.verb == "" {
				switch at(tok, i-1) {
				case "ON", "FOR", "DO", "KEY":
				default:
					top.verb = t
				}
			}
		case "WHERE":
			if top.verb != "" && top.where < 0 {
				top.where = i
			}
		case "RETURNING":
			if top.verb != "" && top.where >= 0 && top.end < 0 {
				top.end = i
			}
		}
	}
	// what is still open at the end: the statement itself, and any
	// parenthesis never closed
	for i := len(stack) - 1; i >= 0; i-- {
		closeFrame(stack[i], len(tok))
	}
	return found
}

// the words of a condition that are no column's name
var notColumns = map[string]bool{"TRUE": true, "FALSE": true, "NULL": true, "NOT": true, "AND": true, "OR": true, "IS": true, "IN": true, "BETWEEN": true, "LIKE": true, "ILIKE": true, "GLOB": true, "EXISTS": true, "SELECT": true, "ANY": true, "ALL": true, "SOME": true, "CASE": true, "WHEN": true, "THEN": true, "ELSE": true, "END": true, "DISTINCT": true, "UNKNOWN": true, "CAST": true, "AS": true, "INT": true, "INTEGER": true, "BIGINT": true, "SMALLINT": true, "TEXT": true, "BOOLEAN": true, "BOOL": true, "NUMERIC": true, "REAL": true, "CURRENT_DATE": true, "CURRENT_TIME": true, "CURRENT_TIMESTAMP": true, "ISNULL": true, "NOTNULL": true}

// namesColumn says whether a condition may name a column: a word that is no
// keyword, no number and no function called, or quoted text - which the
// splitter folds to one word whether it was a name or a string. A condition
// that names none is the same for every row. Whether one that names a column
// is ever false is not decided: WHERE id > 0 is taken as a filter.
//
// Read up to a few hundred words: a condition longer than that is taken as
// a filter, so that a file cannot be made to cost its length squared
func namesColumn(cond []string) bool {
	if len(cond) > 256 {
		return true
	}
	for j, t := range cond {
		if t == "Q" {
			return true
		}
		for i := 0; i < len(t); i++ {
			c := t[i]
			if c >= 0x80 {
				return true
			}
			if !identStart(c) || (i > 0 && identByte(t[i-1])) {
				continue
			}
			end := i
			for end < len(t) && (identByte(t[end]) || t[end] == '.' || t[end] == '$') {
				end++
			}
			word := t[i:end]
			i = end - 1
			if notColumns[word] || (end == len(t) && at(cond, j+1) == "(") {
				continue
			}
			return true
		}
	}
	return false
}

func classifyAlterTable(tok []string, d Dialect) []finding {
	_, i := tableName(tok, 2)
	if i >= len(tok) {
		return unknownStatement
	}
	var found []finding
	depth, start := 0, i
	for j := i; j <= len(tok); j++ {
		if j < len(tok) {
			switch tok[j] {
			case "(":
				depth++
			case ")":
				depth--
			}
		}
		if j == len(tok) || (tok[j] == "," && depth == 0) {
			found = append(found, classifyAction(tok[start:j], d)...)
			start = j + 1
		}
	}
	return found
}

// the functions of a column's default postgres evaluates once, at the
// statement: no row is rewritten for them
// - the ones its documentation names stable ("the current_timestamp family
// of functions qualify as STABLE", xfunc-volatility; now() is
// transaction_timestamp(), functions-datetime) - and the constructs and type
// names that are written like a call and are none
var steadyDefaults = map[string]bool{"NOW": true, "TRANSACTION_TIMESTAMP": true, "COALESCE": true, "NULLIF": true, "CAST": true, "ARRAY": true, "ROW": true, "INTERVAL": true, "NUMERIC": true, "DECIMAL": true, "VARCHAR": true, "CHAR": true, "CHARACTER": true, "TIMESTAMP": true, "TIME": true, "BIT": true, "FLOAT": true}

// and the ones it evaluates for every row, rewriting the table
// - the ones its documentation names volatile: clock_timestamp() (sql-altertable,
// notes), random(), currval(), timeofday() (xfunc-volatility). Any other
// function is not guessed at: the finding is Unknown
var volatileDefaults = map[string]bool{"RANDOM": true, "CLOCK_TIMESTAMP": true, "TIMEOFDAY": true, "CURRVAL": true}

func classifyAction(a []string, d Dialect) []finding {
	if len(a) == 0 {
		return unknownStatement
	}
	switch a[0] {
	case "RENAME":
		if len(a) < 3 {
			return unknownStatement
		}
		return []finding{{Incompatible, "rename", whyOldCode + ": it uses the old name (" + pgAlter + ", " + liteAlter + ")"}}
	case "DROP":
		switch at(a, 1) {
		case "":
			return unknownStatement
		case "CONSTRAINT":
			return unknown("drop-constraint", "a rule is taken away: whether the code relies on it cannot be read")
		}
		found := []finding{{Destructive, "drop-column", "what the column holds is gone: postgres makes it invisible to SQL, sqlite rewrites the table without it (" + pgAlter + ", " + liteAlter + ")"}, {Incompatible, "drop-column", whyOldCode + ": it reads and writes this column"}}
		if d == SQLite {
			found = append(found, finding{Blocking, "drop-column", "sqlite rewrites the table's content to purge the column, in time proportional to the content, holding the database's one write lock (" + liteAlter + ")"})
		}
		return found
	case "VALIDATE":
		if d == Postgres && at(a, 1) == "CONSTRAINT" {
			return nil
		}
	case "ALTER":
		if d != Postgres {
			return unknownStatement
		}
		i := 1
		if at(a, i) == "COLUMN" {
			i++
		}
		// the column's name
		i++
		switch {
		case at(a, i) == "SET" && at(a, i+1) == "DEFAULT" && i+2 < len(a):
			return nil
		case at(a, i) == "DROP" && at(a, i+1) == "NOT" && at(a, i+2) == "NULL":
			return nil
		case at(a, i) == "SET" && at(a, i+1) == "NOT" && at(a, i+2) == "NULL":
			return []finding{
				{Blocking, "set-not-null", "the whole table is scanned under ACCESS EXCLUSIVE, unless a valid CHECK constraint proves no NULL exists (" + pgAlter + ")"},
				{Incompatible, "set-not-null", whyOldCode + ": it may write a NULL here"},
			}
		case at(a, i) == "TYPE" || (at(a, i) == "SET" && at(a, i+1) == "DATA" && at(a, i+2) == "TYPE"):
			return []finding{
				{Blocking, "alter-type", "changing the type of a column normally rewrites the entire table and its indexes under ACCESS EXCLUSIVE (" + pgAlter + ")"},
				{Unknown, "alter-type", "whether the new type holds every value the old one did cannot be read from the file"},
			}
		}
	case "ADD":
		return classifyAdd(a, d)
	}
	return unknownStatement
}

func classifyAdd(a []string, d Dialect) []finding {
	i := 1
	explicit := false
	if at(a, i) == "COLUMN" {
		explicit = true
		i++
	}
	if at(a, i) == "IF" && at(a, i+1) == "NOT" && at(a, i+2) == "EXISTS" {
		i += 3
	}
	if !explicit {
		kind := at(a, i)
		if kind == "CONSTRAINT" {
			kind = at(a, i+2)
		}
		switch kind {
		case "CHECK", "FOREIGN":
			if d != Postgres {
				return unknownStatement
			}
			found := []finding{{Incompatible, "add-constraint", whyOldCode + ": it may write a row this constraint refuses"}}
			if !has(a, "NOT", "VALID") {
				found = append(found, finding{Blocking, "add-constraint", "the table is scanned to verify every row; NOT VALID skips the scan, and VALIDATE CONSTRAINT in a later file takes a lighter lock (" + pgAlter + ")"})
			}
			return found
		case "PRIMARY", "UNIQUE":
			if d != Postgres {
				return unknownStatement
			}
			found := []finding{{Incompatible, "add-constraint", whyOldCode + ": it may write a row this constraint refuses"}}
			if !has(a, "USING", "INDEX") {
				found = append(found, finding{Blocking, "add-constraint", "the index is built under the table's lock; build it with CREATE UNIQUE INDEX CONCURRENTLY and add the constraint USING INDEX (" + pgAlter + ")"})
			}
			return found
		case "EXCLUDE", "CONSTRAINT":
			return unknownStatement
		}
	}
	// a column: its name, its type, and what follows
	col := a[i:]
	if len(col) < 1 || col[0] == "(" {
		return unknownStatement
	}
	if len(col) < 2 && d == Postgres {
		return unknownStatement
	}
	var found []finding
	generated := contains(col, "GENERATED")
	serial := false
	switch at(col, 1) {
	case "SERIAL", "BIGSERIAL", "SMALLSERIAL", "SERIAL2", "SERIAL4", "SERIAL8":
		serial = true
	}
	def := -1
	depth := 0
	for j, t := range col {
		switch t {
		case "(":
			depth++
		case ")":
			depth--
		case "DEFAULT":
			if depth == 0 && def < 0 {
				def = j
			}
		}
	}
	if has(col, "NOT", "NULL") && def < 0 && !generated && !serial {
		found = append(found, finding{Incompatible, "add-not-null", whyOldCode + ": its INSERT names no value for a column that takes no NULL and has no default (sqlite refuses the statement itself: " + liteAlter + ")"})
	}
	if d != Postgres {
		return found
	}
	rewrite := "the entire table and its indexes are rewritten under ACCESS EXCLUSIVE (" + pgAlter + ", notes)"
	switch {
	case serial:
		found = append(found, finding{Unknown, "add-serial", "a serial column's default is nextval(): if postgres takes it as volatile, as it does a function that changes within a statement, " + rewrite})
	case generated && (contains(col, "STORED") || contains(col, "IDENTITY")):
		found = append(found, finding{Blocking, "add-generated", "a stored generated column or an identity column: " + rewrite})
	}
	if def >= 0 {
		depth = 0
	scan:
		for j := def + 1; j < len(col); j++ {
			switch col[j] {
			case "(":
				depth++
				name := col[j-1]
				if j-1 == def || name == "(" || name == "," || !identStart(name[0]) {
					continue
				}
				if dot := strings.LastIndexByte(name, '.'); dot >= 0 {
					name = name[dot+1:]
				}
				switch {
				case volatileDefaults[name]:
					found = append(found, finding{Blocking, "volatile-default", "a volatile default is evaluated for every row: " + rewrite})
					break scan
				case !steadyDefaults[name]:
					found = append(found, finding{Unknown, "default-function", "the default calls a function the reader does not know: if it is volatile, the entire table is rewritten (" + pgAlter + ", notes)"})
					break scan
				}
			case ")":
				depth--
			case "NOT", "NULL", "CHECK", "REFERENCES", "CONSTRAINT", "UNIQUE", "PRIMARY", "GENERATED":
				if depth == 0 {
					break scan
				}
			}
		}
	}
	return found
}
